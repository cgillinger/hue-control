const express = require('express');
const client = require('../hue/client');
const bridge = require('../hue/bridge');
const { discover } = require('../hue/discovery');
const { authenticate, requireAdmin } = require('../middleware/auth');
const { userOwnsRoom } = require('../access');
const { buildState } = require('../hue/state');
const coexistence = require('../coexistence');
const { wrap } = require('../async');
const { sendErr } = require('../sendErr');
const finder = require('../finder');
const shows = require('../shows');
const contactLog = require('../contactLog');
const order = require('../order');

const router = express.Router();

// The CLIP payload for a control request, or null when the body holds nothing
// we can act on (the bridge rejects an empty update).
function stateFrom(body) {
  const state = buildState(body);
  return Object.keys(state).length ? state : null;
}

const NOTHING_TO_SET = 'Inget att ändra — ange on, brightness, mirek, color eller effect';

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
    const reach = await bridge.roomReach(rooms).catch(() => new Map()); // a hint only
    res.json(
      order.sort(req.user.id, 'rooms', rooms).map((r) => ({
        id: r.id,
        name: r.metadata?.name,
        groupedLightId: bridge.roomGroupedLightId(r),
        ...reach.get(r.id),
      }))
    );
  } catch (err) {
    sendErr(res, err);
  }
}));

// The user's own order of their rooms (scope 'rooms') or of a room's lamps.
router.put('/order/:scope', authenticate, (req, res) => {
  const { scope } = req.params;
  if (scope !== 'rooms' && req.user.role !== 'admin' && !userOwnsRoom(req.user.id, scope)) {
    return res.status(403).json({ error: 'Du har inte tillgång till det här rummet' });
  }
  if (!order.valid(req.body?.ids)) return res.status(400).json({ error: 'ids måste vara en lista' });
  order.save(req.user.id, scope, req.body.ids);
  return res.json({ ok: true });
});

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
    await finder.yieldAll();
    const ended = await shows.yieldRoom(roomId);
    await bridge.setGroupedLight(groupId, state);
    if (!state.dimming) await shows.relevel(ended);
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
    const [lights, map, unreachable] = await Promise.all([
      bridge.getLights(),
      bridge.lightRoomMap(),
      bridge.unreachableDevices().catch(() => new Set()), // a hint only; never block the view
    ]);
    const outages = contactLog.current();
    const inRoom = lights.filter((l) => map.get(l.id) === req.params.id);
    res.json(
      order.sort(req.user.id, req.params.id, inRoom).map((l) => ({
        id: l.id,
        name: l.metadata?.name,
        on: l.on?.on,
        brightness: l.dimming?.brightness,
        hasColor: !!l.color,
        hasTemperature: !!l.color_temperature,
        plug: l.metadata?.archetype === 'plug',
        reachable: !unreachable.has(l.owner?.rid),
        outage: outages.get(l.owner?.rid),
        effects: l.effects?.effect_values || [],
        shows: shows.supported(l),
        show: shows.running(l.id),
        showLeftMs: shows.remaining(l.id),
      }))
    );
  } catch (err) {
    sendErr(res, err);
  }
}));

const NOT_YOUR_LAMP = 'Du har inte tillgång till den här lampan';

async function mayControl(user, lightId) {
  if (user.role === 'admin') return true;
  const roomId = (await bridge.lightRoomMap()).get(lightId);
  return !!roomId && userOwnsRoom(user.id, roomId);
}

// Blink a lamp so it can be found in the house; DELETE ends it early.
router.post('/lights/:id/find', authenticate, wrap(async (req, res) => {
  try {
    if (!(await mayControl(req.user, req.params.id))) return res.status(403).json({ error: NOT_YOUR_LAMP });
    const durationMs = await finder.start(req.params.id);
    if (!durationMs) return res.status(404).json({ error: 'Lampan finns inte' });
    res.json({ durationMs });
  } catch (err) {
    sendErr(res, err);
  }
}));

router.delete('/lights/:id/find', authenticate, wrap(async (req, res) => {
  try {
    if (!(await mayControl(req.user, req.params.id))) return res.status(403).json({ error: NOT_YOUR_LAMP });
    await finder.stop(req.params.id);
    res.json({ ok: true });
  } catch (err) {
    sendErr(res, err);
  }
}));

// Server-run effects; DELETE ends one and puts the lamp back.
const SHOW_STATUS = { UNKNOWN_SHOW: 400, NO_LAMP: 404, UNSUPPORTED: 409 };

router.post('/lights/:id/show', authenticate, wrap(async (req, res) => {
  try {
    if (!(await mayControl(req.user, req.params.id))) return res.status(403).json({ error: NOT_YOUR_LAMP });
    res.json(await shows.start(req.params.id, req.body?.show, req.body?.durationMs));
  } catch (err) {
    if (SHOW_STATUS[err.code]) return res.status(SHOW_STATUS[err.code]).json({ error: err.message });
    sendErr(res, err);
  }
}));

router.delete('/lights/:id/show', authenticate, wrap(async (req, res) => {
  try {
    if (!(await mayControl(req.user, req.params.id))) return res.status(403).json({ error: NOT_YOUR_LAMP });
    await shows.stop(req.params.id);
    res.json({ ok: true });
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
    if (!(await mayControl(req.user, lightId))) {
      return res.status(403).json({ error: NOT_YOUR_LAMP });
    }
    await finder.yieldTo(lightId);
    const brightness = await shows.yieldTo(lightId);
    if (brightness !== undefined && !state.dimming) state.dimming = { brightness };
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
// so a paused "Vakna Alva" is never a mystery.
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
