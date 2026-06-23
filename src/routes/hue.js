const express = require('express');
const db = require('../db');
const client = require('../hue/client');
const bridge = require('../hue/bridge');
const { discover } = require('../hue/discovery');
const { authenticate, requireAdmin } = require('../middleware/auth');

const router = express.Router();

// Effects supported by the CLIP v2 API. The bridge rejects effects a given lamp
// can't do, so this is just an allow-list to avoid forwarding arbitrary strings.
const EFFECTS = new Set([
  'no_effect', 'candle', 'fire', 'prism', 'sparkle', 'opal',
  'glisten', 'cosmos', 'sunbeam', 'enchant', 'underwater',
]);

function sendErr(res, err) {
  const status = { NO_BRIDGE: 409, UNREACHABLE: 503, UNAUTHORIZED: 401, LINK_BUTTON: 428 };
  res.status(status[err.code] || 500).json({ error: err.message, code: err.code });
}

function userOwnsRoom(userId, roomId) {
  return !!db
    .prepare('SELECT 1 FROM user_rooms WHERE user_id = ? AND hue_room_id = ?')
    .get(userId, roomId);
}

// Translate a simple request body into a CLIP v2 light/group state payload.
function buildState(input = {}) {
  const state = {};
  if (typeof input.on === 'boolean') state.on = { on: input.on };
  if (typeof input.brightness === 'number') {
    state.dimming = { brightness: Math.max(0, Math.min(100, input.brightness)) };
  }
  if (typeof input.mirek === 'number') {
    state.color_temperature = { mirek: Math.max(153, Math.min(500, input.mirek)) };
  }
  if (input.color && typeof input.color.x === 'number' && typeof input.color.y === 'number') {
    state.color = { xy: { x: input.color.x, y: input.color.y } };
  }
  if (typeof input.effect === 'string' && EFFECTS.has(input.effect)) {
    state.effects = { effect: input.effect };
  }
  // Smooth transition (e.g. a slow sunrise fade), capped at ~100 minutes.
  if (typeof input.durationMs === 'number' && input.durationMs > 0) {
    state.dynamics = { duration: Math.min(Math.round(input.durationMs), 6000000) };
  }
  return state;
}

// --- Bridge setup (admin) -------------------------------------------------

router.get('/status', authenticate, async (req, res) => {
  const stored = bridge.getStored();
  if (!stored) return res.json({ paired: false });
  try {
    const b = await bridge.resolve();
    res.json({ paired: true, reachable: true, bridgeid: b.bridgeid, ip: b.ip });
  } catch (err) {
    res.json({ paired: true, reachable: false, bridgeid: stored.bridgeid, code: err.code });
  }
});

router.get('/discover', authenticate, requireAdmin, async (req, res) => {
  try {
    res.json(await discover());
  } catch (err) {
    sendErr(res, err);
  }
});

// Press the bridge's link button first, then call this. If ip is omitted and
// exactly one bridge is discovered, it is used automatically.
router.post('/pair', authenticate, requireAdmin, async (req, res) => {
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
});

// --- Rooms ----------------------------------------------------------------

// List rooms; children see only the rooms assigned to them.
router.get('/rooms', authenticate, async (req, res) => {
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
});

// Control a whole room (on/off, brightness, fade duration).
router.put('/rooms/:id', authenticate, async (req, res) => {
  const roomId = req.params.id;
  if (req.user.role !== 'admin' && !userOwnsRoom(req.user.id, roomId)) {
    return res.status(403).json({ error: 'Du har inte tillgång till det här rummet' });
  }
  try {
    const rooms = await bridge.getRooms();
    const room = rooms.find((r) => r.id === roomId);
    if (!room) return res.status(404).json({ error: 'Rummet finns inte' });
    const groupId = bridge.roomGroupedLightId(room);
    if (!groupId) return res.status(409).json({ error: 'Rummet saknar styrbara lampor' });
    await bridge.setGroupedLight(groupId, buildState(req.body));
    res.json({ ok: true });
  } catch (err) {
    sendErr(res, err);
  }
});

// --- Individual lights ----------------------------------------------------

// All lights with their supported effects (admin: for setup / PWA building).
router.get('/lights', authenticate, requireAdmin, async (req, res) => {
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
});

// Control a single light (on/off, brightness, colour, effect). A child may only
// touch a light that lives in a room assigned to them.
router.put('/lights/:id', authenticate, async (req, res) => {
  const lightId = req.params.id;
  try {
    if (req.user.role !== 'admin') {
      const roomId = (await bridge.lightRoomMap()).get(lightId);
      if (!roomId || !userOwnsRoom(req.user.id, roomId)) {
        return res.status(403).json({ error: 'Du har inte tillgång till den här lampan' });
      }
    }
    await bridge.setLight(lightId, buildState(req.body));
    res.json({ ok: true });
  } catch (err) {
    sendErr(res, err);
  }
});

module.exports = router;
