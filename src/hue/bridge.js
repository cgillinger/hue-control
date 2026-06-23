const db = require('../db');
const client = require('./client');
const { discover } = require('./discovery');

// High-level bridge manager: persistence, IP-change resilience, and CLIP v2 calls.

function getStored() {
  return db.prepare('SELECT * FROM bridge WHERE id = 1').get();
}

function saveBridge({ bridgeid, ip, appKey, clientKey }) {
  db.prepare(
    `INSERT INTO bridge (id, bridgeid, ip, app_key, client_key, last_seen)
     VALUES (1, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(id) DO UPDATE SET
       bridgeid   = excluded.bridgeid,
       ip         = excluded.ip,
       app_key    = COALESCE(excluded.app_key, bridge.app_key),
       client_key = COALESCE(excluded.client_key, bridge.client_key),
       last_seen  = datetime('now')`
  ).run(bridgeid.toLowerCase(), ip, appKey ?? null, clientKey ?? null);
}

function touch(ip) {
  db.prepare("UPDATE bridge SET ip = ?, last_seen = datetime('now') WHERE id = 1").run(ip);
}

function isPaired() {
  const b = getStored();
  return !!(b && b.app_key);
}

// Return a reachable bridge row, transparently healing a changed IP.
async function resolve() {
  const stored = getStored();
  if (!stored) {
    const e = new Error('Ingen brygga är ihopparad ännu');
    e.code = 'NO_BRIDGE';
    throw e;
  }

  // Fast path: the stored IP still answers and is the right bridge.
  const hit = await client.probe(stored.ip);
  if (hit && hit.bridgeid === stored.bridgeid) {
    touch(stored.ip);
    return stored;
  }

  // IP likely changed — re-discover on the LAN and match by stable bridgeid.
  const match = (await discover()).find((b) => b.id === stored.bridgeid);
  if (match) {
    if (match.ip !== stored.ip) touch(match.ip);
    return { ...stored, ip: match.ip };
  }

  const e = new Error('Hittar inte bryggan på nätverket');
  e.code = 'UNREACHABLE';
  throw e;
}

async function api(method, resourcePath, body) {
  const b = await resolve();
  const res = await client.clip(b.ip, b.app_key, resourcePath, { method, body });
  if (res.status === 401 || res.status === 403) {
    const e = new Error('Brygg-nyckeln avvisades — para om bryggan');
    e.code = 'UNAUTHORIZED';
    throw e;
  }
  if (res.status >= 400) {
    const detail = res.body?.errors?.[0]?.description || `HTTP ${res.status}`;
    throw new Error(`Bryggan svarade med fel: ${detail}`);
  }
  return res.body?.data ?? [];
}

const getRooms = () => api('GET', '/room');
const getDevices = () => api('GET', '/device');
const getLights = () => api('GET', '/light');
const setGroupedLight = (id, state) => api('PUT', `/grouped_light/${id}`, state);
const setLight = (id, state) => api('PUT', `/light/${id}`, state);

// Native bridge routines/automations (created by the Hue app or accessories).
// Third parties can read these and toggle them on/off, but cannot create them.
const getBehaviors = () => api('GET', '/behavior_instance');
const setBehaviorEnabled = (id, enabled) =>
  api('PUT', `/behavior_instance/${id}`, { enabled: !!enabled });

// Deep-scan a behavior's configuration for resource references of given rtypes.
function collectRids(node, rtypes, out) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const x of node) collectRids(x, rtypes, out);
    return out;
  }
  if (typeof node.rid === 'string' && rtypes.has(node.rtype)) out.add(node.rid);
  for (const key of Object.keys(node)) collectRids(node[key], rtypes, out);
  return out;
}

// A behavior is event-triggered (a switch or sensor) if its configuration
// references a controlling device. Such routines react to button presses or
// motion and don't collide with a timed schedule — only time-based routines
// (wake-up, timers), which reference no device, are real schedule conflicts.
function isDeviceTriggered(behavior) {
  return collectRids(behavior.configuration, new Set(['device']), new Set()).size > 0;
}

// Which bridge behaviors touch a given room (directly or via its grouped_light).
// Used to warn about — or take over — routines that would collide with our own
// schedules for the same room.
async function behaviorsForRoom(roomId) {
  const [rooms, behaviors] = await Promise.all([getRooms(), getBehaviors()]);
  const room = rooms.find((r) => r.id === roomId);
  const groupId = room ? roomGroupedLightId(room) : null;
  return behaviors.filter((b) => {
    const refs = collectRids(b.configuration, new Set(['room', 'zone', 'grouped_light']), new Set());
    return refs.has(roomId) || (groupId && refs.has(groupId));
  });
}

// Map a room's resource id to its grouped_light service id (used to control the
// whole room at once).
function roomGroupedLightId(room) {
  return room?.services?.find((s) => s.rtype === 'grouped_light')?.rid || null;
}

// Build a lightId -> roomId map by joining rooms -> devices -> light services.
async function lightRoomMap() {
  const [rooms, devices] = await Promise.all([getRooms(), getDevices()]);
  const deviceToRoom = new Map();
  for (const room of rooms) {
    for (const child of room.children || []) {
      if (child.rtype === 'device') deviceToRoom.set(child.rid, room.id);
    }
  }
  const map = new Map();
  for (const dev of devices) {
    const roomId = deviceToRoom.get(dev.id);
    if (!roomId) continue;
    for (const svc of dev.services || []) {
      if (svc.rtype === 'light') map.set(svc.rid, roomId);
    }
  }
  return map;
}

module.exports = {
  getStored,
  saveBridge,
  isPaired,
  resolve,
  getRooms,
  getDevices,
  getLights,
  setGroupedLight,
  setLight,
  getBehaviors,
  setBehaviorEnabled,
  behaviorsForRoom,
  isDeviceTriggered,
  roomGroupedLightId,
  lightRoomMap,
};
