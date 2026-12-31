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
const tiles = require('../tiles');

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

const hasTiles = (user) => user.role !== 'admin' && tiles.list(user.id).length > 0;
const mayView = (user, roomId) => (roomId === tiles.OWN
  ? hasTiles(user)
  : user.role === 'admin' || userOwnsRoom(user.id, roomId));

// Every lamp on the bridge, in the form the app gets them.
async function allLamps() {
  const [lights, unreachable] = await Promise.all([
    bridge.getLights(),
    bridge.unreachableDevices().catch(() => new Set()), // a hint only; never block the view
  ]);
  const outages = contactLog.current();
  return lights.map((l) => ({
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
  }));
}

// List rooms; children see only the rooms assigned to them, and their own lamps.
router.get('/rooms', authenticate, wrap(async (req, res) => {
  try {
    let rooms = await bridge.getRooms();
    if (req.user.role !== 'admin') {
      rooms = rooms.filter((r) => userOwnsRoom(req.user.id, r.id));
    }
    const reach = await bridge.roomReach(rooms).catch(() => new Map()); // a hint only
    const list = rooms.map((r) => ({
      id: r.id,
      name: r.metadata?.name,
      groupedLightId: bridge.roomGroupedLightId(r),
      ...reach.get(r.id),
    }));
    if (hasTiles(req.user)) {
      const own = tiles.view(req.user.id, await allLamps());
      list.push({
        id: tiles.OWN,
        name: list.length ? 'Egna lampor' : 'Hemma',
        groupedLightId: tiles.OWN,
        lights: own.length,
        unreachable: own.filter((l) => !l.reachable).length,
        lit: own.filter((l) => l.reachable && l.on).length,
      });
    }
    res.json(order.sort(req.user.id, 'rooms', list));
  } catch (err) {
    sendErr(res, err);
  }
}));

// The user's own order of their rooms (scope 'rooms') or of a room's lamps.
router.put('/order/:scope', authenticate, (req, res) => {
  const { scope } = req.params;
  if (scope !== 'rooms' && !mayView(req.user, scope)) {
    return res.status(403).json({ error: 'Du har inte tillgång till det här rummet' });
  }
  if (!order.valid(req.body?.ids)) return res.status(400).json({ error: 'ids måste vara en lista' });
  order.save(req.user.id, scope, req.body.ids);
  return res.json({ ok: true });
});

// Control a whole room (on/off, brightness, fade duration).
router.put('/rooms/:id', authenticate, wrap(async (req, res) => {
  const roomId = req.params.id;
  if (!mayView(req.user, roomId)) {
    return res.status(403).json({ error: 'Du har inte tillgång till det här rummet' });
  }
  const state = stateFrom(req.body);
  if (!state) return res.status(400).json({ error: NOTHING_TO_SET });
  try {
    if (roomId === tiles.OWN) {
      const ids = await existing(tiles.list(req.user.id).flatMap((t) => t.lights));
      await each(ids, (id) => command(id, state));
      return res.json({ ok: true });
    }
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

// All lights and the room each is in (admin: to hand out single lamps).
router.get('/lights', authenticate, requireAdmin, wrap(async (req, res) => {
  try {
    const [lamps, map, rooms] = await Promise.all([allLamps(), bridge.lightRoomMap(), bridge.getRooms()]);
    const names = new Map(rooms.map((r) => [r.id, r.metadata?.name]));
    res.json(lamps.map((l) => ({ ...l, room: names.get(map.get(l.id)) })));
  } catch (err) {
    sendErr(res, err);
  }
}));

// Lights in one room, with each light's supported effects. A child may read a
// room assigned to them — this drives the effect picker.
router.get('/rooms/:id/lights', authenticate, wrap(async (req, res) => {
  const roomId = req.params.id;
  if (!mayView(req.user, roomId)) {
    return res.status(403).json({ error: 'Du har inte tillgång till det här rummet' });
  }
  try {
    const [lamps, map] = await Promise.all([allLamps(), roomId === tiles.OWN ? null : bridge.lightRoomMap()]);
    const list = map ? lamps.filter((l) => map.get(l.id) === roomId) : tiles.view(req.user.id, lamps);
    res.json(order.sort(req.user.id, roomId, list));
  } catch (err) {
    sendErr(res, err);
  }
}));

// Those of the lamps that are still on the bridge. The answer is kept for a
// while: a slider being dragged asks for the same lamps several times a second.
const KNOWN_MS = 60 * 1000;
let known = { at: -Infinity, ids: new Set() };
async function existing(ids) {
  const fresh = () => performance.now() - known.at < KNOWN_MS && ids.every((id) => known.ids.has(id));
  if (!fresh()) known = { ids: new Set((await bridge.getLights()).map((l) => l.id)), at: performance.now() };
  return [...new Set(ids)].filter((id) => known.ids.has(id));
}

// The lamps a request is about: the one named, or all in one of the user's own
// tiles. Null when they may not touch it.
async function targets(user, id) {
  const tile = tiles.find(user.id, id);
  if (tile && user.role !== 'admin') return existing(tile.lights);
  if (user.role === 'admin') return [id];
  const roomId = (await bridge.lightRoomMap()).get(id);
  return roomId && userOwnsRoom(user.id, roomId) ? [id] : null;
}

// Do it to every lamp. One that fails (no power, say) does not spoil the rest:
// only when all fail is it an error. Returns the first result.
async function each(ids, work) {
  const results = await Promise.allSettled(ids.map(work));
  const done = results.find((r) => r.status === 'fulfilled');
  if (!done && results.length) throw results[0].reason;
  return done?.value;
}

async function command(lightId, wanted) {
  const state = { ...wanted };
  await finder.yieldTo(lightId);
  const brightness = await shows.yieldTo(lightId);
  if (brightness !== undefined && !state.dimming) state.dimming = { brightness };
  await bridge.setLight(lightId, state);
}

const SHOW_STATUS = { UNKNOWN_SHOW: 400, NO_LAMP: 404, UNSUPPORTED: 409 };

// A route for one lamp or tile: checks access, then `work(ids, req)` gives the answer.
const lampRoute = (work) => wrap(async (req, res) => {
  try {
    const ids = await targets(req.user, req.params.id);
    if (!ids) return res.status(403).json({ error: 'Du har inte tillgång till den här lampan' });
    if (!ids.length) return res.status(404).json({ error: 'Lampan finns inte' });
    return res.json(await work(ids, req));
  } catch (err) {
    if (SHOW_STATUS[err.code]) return res.status(SHOW_STATUS[err.code]).json({ error: err.message });
    return sendErr(res, err);
  }
});

// Blink a lamp so it can be found in the house; DELETE ends it early.
router.post('/lights/:id/find', authenticate, lampRoute(async (ids) => {
  const durations = await Promise.all(ids.map((id) => finder.start(id)));
  const durationMs = Math.max(...durations.map((d) => d || 0));
  if (!durationMs) throw Object.assign(new Error('Lampan finns inte'), { code: 'NO_LAMP' });
  return { durationMs };
}));

router.delete('/lights/:id/find', authenticate, lampRoute(async (ids) => {
  await each(ids, (id) => finder.stop(id));
  return { ok: true };
}));

// Server-run effects; DELETE ends one and puts the lamp back.
router.post('/lights/:id/show', authenticate, lampRoute((ids, req) =>
  each(ids, (id) => shows.start(id, req.body?.show, req.body?.durationMs))));

router.delete('/lights/:id/show', authenticate, lampRoute(async (ids) => {
  await each(ids, (id) => shows.stop(id));
  return { ok: true };
}));

// Control a single light (on/off, brightness, colour, effect). A child may only
// touch a light in a room assigned to them, or one of their own tiles.
const setLamp = lampRoute(async (ids, req) => {
  const state = stateFrom(req.body);
  await each(ids, (id) => command(id, state));
  return { ok: true };
});
router.put('/lights/:id', authenticate, (req, res, next) => {
  if (!stateFrom(req.body)) return res.status(400).json({ error: NOTHING_TO_SET });
  return setLamp(req, res, next);
});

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
