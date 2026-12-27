const express = require('express');
const client = require('../hue/client');
const bridge = require('../hue/bridge');
const { discover } = require('../hue/discovery');
const { authenticate, requireAdmin } = require('../middleware/auth');
const { userOwnsRoom } = require('../access');
const { buildState } = require('../hue/state');
const coexistence = require('../coexistence');
const { wrap } = require('../async');

const router = express.Router();

// The CLIP payload for a control request, or null when the body holds nothing
// we can act on (the bridge rejects an empty update).
function stateFrom(body) {
  const state = buildState(body);
  return Object.keys(state).length ? state : null;
}

const NOTHING_TO_SET = 'Inget att ändra — ange on, brightness, mirek, color eller effect';

function sendErr(res, err) {
  // A rejected bridge key is 502, not 401: 401 is reserved for "not signed in to
  // this app", which the frontend answers by showing the sign-in screen.
  const status = { NO_BRIDGE: 409, UNREACHABLE: 503, UNAUTHORIZED: 502, LINK_BUTTON: 428 };
  res.status(status[err.code] || 500).json({ error: err.message, code: err.code });
}

// --- Bridge setup (admin) -------------------------------------------------

router.get('/status', authenticate, wrap(async (req, res) => {
  const stored = bridge.getStored();
  if (!stored) return res.json({ paired: false });
  try {
    const b = await bridge.resolve();
    res.json({ paired: true, reachable: true, bridgeid: b.bridgeid, ip: b.ip });
  } catch (err) {
    res.json({ paired: true, reachable: false, bridgeid: stored.bridgeid, code: err.code });
  }
}));

router.get('/discover', authenticate, requireAdmin, wrap(async (req, res) => {
  try {
    res.json(await discover());
  } catch (err) {
    sendErr(res, err);
  }
}));

// Press the bridge's link button first, then call this. If ip is omitted and
// exactly one bridge is discovered, it is used automatically.
router.post('/pair', authenticate, requireAdmin, wrap(async (req, res) => {
  try {
    let ip = req.body?.ip;
    let bridgeid = req.body?.bridgeid;
    if (!ip) {
      const found = await discover();
      if (found.length !== 1) {
        return res.status(400).json({
          error: 'Ange ip för bryggan (kunde inte välja automatiskt)',
          found,
        });
      }
      ip = found[0].ip;
      bridgeid = found[0].id;
    }
    if (!bridgeid) {
      const probe = await client.probe(ip);
      if (!probe) return res.status(503).json({ error: 'Bryggan svarar inte på den adressen' });
      bridgeid = probe.bridgeid;
    }
    const { appKey, clientKey } = await client.pair(ip);
    bridge.saveBridge({ bridgeid, ip, appKey, clientKey });
    res.json({ paired: true, bridgeid, ip });
  } catch (err) {
    sendErr(res, err);
  }
}));

// --- Rooms ----------------------------------------------------------------

// List rooms; children see only the rooms assigned to them.
router.get('/rooms', authenticate, wrap(async (req, res) => {
  try {
    let rooms = await bridge.getRooms();
    if (req.user.role !== 'admin') {
      rooms = rooms.filter((r) => userOwnsRoom(req.user.id, r.id));
    }
    res.json(
      rooms.map((r) => ({
        id: r.id,
        name: r.metadata?.name,
        groupedLightId: bridge.roomGroupedLightId(r),
      }))
    );
  } catch (err) {
    sendErr(res, err);
  }
}));

// Control a whole room (on/off, brightness, fade duration).
router.put('/rooms/:id', authenticate, wrap(async (req, res) => {
  const roomId = req.params.id;
  if (req.user.role !== 'admin' && !userOwnsRoom(req.user.id, roomId)) {
    return res.status(403).json({ error: 'Du har inte tillgång till det här rummet' });
  }
  const state = stateFrom(req.body);
  if (!state) return res.status(400).json({ error: NOTHING_TO_SET });
  try {
    const rooms = await bridge.getRooms();
    const room = rooms.find((r) => r.id === roomId);
    if (!room) return res.status(404).json({ error: 'Rummet finns inte' });
    const groupId = bridge.roomGroupedLightId(room);
    if (!groupId) return res.status(409).json({ error: 'Rummet saknar styrbara lampor' });
    await bridge.setGroupedLight(groupId, state);
    res.json({ ok: true });
  } catch (err) {
    sendErr(res, err);
  }
}));

// --- Individual lights ----------------------------------------------------

// All lights with their supported effects (admin: for setup / PWA building).
router.get('/lights', authenticate, requireAdmin, wrap(async (req, res) => {
  try {
    const lights = await bridge.getLights();
    res.json(
      lights.map((l) => ({
        id: l.id,
        name: l.metadata?.name,
        on: l.on?.on,
        brightness: l.dimming?.brightness,
        effects: l.effects?.effect_values || [],
      }))
    );
  } catch (err) {
    sendErr(res, err);
  }
}));

// Lights in one room, with each light's supported effects. A child may read a
// room assigned to them — this drives the effect picker.
router.get('/rooms/:id/lights', authenticate, wrap(async (req, res) => {
  if (req.user.role !== 'admin' && !userOwnsRoom(req.user.id, req.params.id)) {
    return res.status(403).json({ error: 'Du har inte tillgång till det här rummet' });
  }
  try {
    const [lights, map] = await Promise.all([bridge.getLights(), bridge.lightRoomMap()]);
    const inRoom = lights.filter((l) => map.get(l.id) === req.params.id);
    res.json(
      inRoom.map((l) => ({
        id: l.id,
        name: l.metadata?.name,
        on: l.on?.on,
        brightness: l.dimming?.brightness,
        hasColor: !!l.color,
        effects: l.effects?.effect_values || [],
      }))
    );
  } catch (err) {
    sendErr(res, err);
  }
}));

// Control a single light (on/off, brightness, colour, effect). A child may only
// touch a light that lives in a room assigned to them.
router.put('/lights/:id', authenticate, wrap(async (req, res) => {
  const lightId = req.params.id;
  const state = stateFrom(req.body);
  if (!state) return res.status(400).json({ error: NOTHING_TO_SET });
  try {
    if (req.user.role !== 'admin') {
      const roomId = (await bridge.lightRoomMap()).get(lightId);
      if (!roomId || !userOwnsRoom(req.user.id, roomId)) {
        return res.status(403).json({ error: 'Du har inte tillgång till den här lampan' });
      }
    }
    await bridge.setLight(lightId, state);
    res.json({ ok: true });
  } catch (err) {
    sendErr(res, err);
  }
}));

// --- Native bridge routines (coexistence) ---------------------------------

function behaviorJson(b) {
  return {
    id: b.id,
    name: (b.metadata?.name || '(namnlös)').trim(),
    enabled: b.enabled,
    deviceTriggered: bridge.isDeviceTriggered(b), // switch/sensor vs time-based
    scriptId: b.script_id,
  };
}

// All routines that live on the bridge (Hue app, dimmer switches, sensors...).
router.get('/behaviors', authenticate, requireAdmin, wrap(async (req, res) => {
  try {
    const list = await bridge.getBehaviors();
    res.json(list.map(behaviorJson));
  } catch (err) {
    sendErr(res, err);
  }
}));

// Enable/disable a bridge routine — lets our app "take over" a room without
// deleting the original routine (just turns it off).
router.put('/behaviors/:id', authenticate, requireAdmin, wrap(async (req, res) => {
  if (typeof req.body?.enabled !== 'boolean') {
    return res.status(400).json({ error: 'enabled (true/false) krävs' });
  }
  try {
    await bridge.setBehaviorEnabled(req.params.id, req.body.enabled);
    res.json({ ok: true });
  } catch (err) {
    sendErr(res, err);
  }
}));

// Bridge routines that touch a specific room — drives the conflict warning.
router.get('/rooms/:id/behaviors', authenticate, wrap(async (req, res) => {
  if (req.user.role !== 'admin' && !userOwnsRoom(req.user.id, req.params.id)) {
    return res.status(403).json({ error: 'Du har inte tillgång till det här rummet' });
  }
  try {
    const list = await bridge.behaviorsForRoom(req.params.id);
    res.json(list.map(behaviorJson));
  } catch (err) {
    sendErr(res, err);
  }
}));

// Bridge routines we have paused on the user's behalf, with one-click restore —
// so a paused "Vakna Lova" is never a mystery.
router.get('/overrides', authenticate, requireAdmin, (req, res) => {
  res.json(coexistence.listActive());
});

router.post('/overrides/:behaviorId/restore', authenticate, requireAdmin, wrap(async (req, res) => {
  try {
    await coexistence.restoreBehavior(req.params.behaviorId);
    res.json({ ok: true });
  } catch (err) {
    sendErr(res, err);
  }
}));

module.exports = router;
