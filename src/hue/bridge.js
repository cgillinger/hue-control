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

function bridgeError(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

// Discovery is slow (mDNS wait + a rate-limited cloud broker), so concurrent
// callers share one run, and after a miss we do not look again for a while.
const REDISCOVER_COOLDOWN_MS = 30 * 1000;
let discovering = null;
let lastMiss = 0;

async function rediscover(bridgeid) {
  if (Date.now() - lastMiss < REDISCOVER_COOLDOWN_MS) return null;
  if (!discovering) {
    discovering = discover().finally(() => {
      discovering = null;
    });
  }
  const match = (await discovering).find((b) => b.id === bridgeid);
  // Confirm the address really is our bridge before the app key is sent there.
  const hit = match ? await client.probe(match.ip) : null;
  if (!hit || hit.bridgeid !== bridgeid) {
    lastMiss = Date.now();
    return null;
  }
  return match;
}

// Return a reachable bridge row, transparently healing a changed IP.
async function resolve() {
  const stored = getStored();
  if (!stored) throw bridgeError('NO_BRIDGE', 'Ingen brygga är ihopparad ännu');

  // Fast path: the stored IP still answers and is the right bridge.
  const hit = await client.probe(stored.ip);
  if (hit && hit.bridgeid === stored.bridgeid) {
    touch(stored.ip);
    return stored;
  }

  // IP likely changed — re-discover on the LAN and match by stable bridgeid.
  const match = await rediscover(stored.bridgeid);
  if (match) {
    touch(match.ip);
    return { ...stored, ip: match.ip };
  }

  throw bridgeError('UNREACHABLE', 'Hittar inte bryggan på nätverket');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The bridge answers 429/503 when commands arrive faster than it can pass them
// on to the lamps. Those are worth a short wait and another try.
const BUSY = new Set([429, 503]);
const BACKOFF_MS = [300, 1200];

async function retryBusy(call) {
  for (let attempt = 0; ; attempt++) {
    const res = await call();
    if (!BUSY.has(res.status) || attempt >= BACKOFF_MS.length) return res;
    await sleep(BACKOFF_MS[attempt]);
  }
}

// Errors raised while connecting: the request never reached the bridge.
const NOT_SENT = new Set(['ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'EHOSTDOWN']);

// Shared by both API generations: stored address first, healing and busy retry.
async function withBridge(method, call, refused) {
  const stored = getStored();
  if (!stored || !stored.app_key) throw bridgeError('NO_BRIDGE', 'Ingen brygga är ihopparad ännu');
  const send = (b) => retryBusy(() => call(b));

  // Go straight to the last known address. Only when that fails do we spend
  // time on finding out where the bridge is now.
  let res;
  try {
    res = await send(stored);
  } catch (err) {
    // A POST that may have arrived must not be sent again.
    if (method === 'POST' && !NOT_SENT.has(err.code)) {
      throw bridgeError('UNREACHABLE', 'Bryggan svarade inte');
    }
    res = await send(await resolve());
  }
  if (refused(res)) {
    // Another device may have taken over the old address; ask the real bridge
    // before concluding that the key is no longer valid.
    const b = await resolve();
    if (b.ip !== stored.ip) res = await send(b);
  }
  if (refused(res)) {
    throw bridgeError('UNAUTHORIZED', 'Brygg-nyckeln avvisades — para om bryggan');
  }
  return res;
}

const refusedStatus = (res) => res.status === 401 || res.status === 403;

async function api(method, resourcePath, body) {
  const res = await withBridge(
    method,
    (b) => client.clip(b.ip, b.app_key, resourcePath, { method, body }),
    refusedStatus
  );
  if (res.status >= 400) {
    const detail = res.body?.errors?.[0]?.description || `HTTP ${res.status}`;
    throw new Error(`Bryggan svarade med fel: ${detail}`);
  }
  return res.body?.data ?? [];
}

// v1 reports failures as HTTP 200 with an array of error objects.
const v1Errors = (res) => (Array.isArray(res.body) ? res.body.filter((x) => x?.error) : []);

async function apiV1(method, resourcePath, body) {
  const res = await withBridge(
    method,
    (b) => client.v1(b.ip, b.app_key, resourcePath, { method, body }),
    (r) => refusedStatus(r) || v1Errors(r).some((x) => x.error.type === 1)
  );
  const errors = v1Errors(res);
  const ok =
    res.status < 400 &&
    !errors.length &&
    (method === 'GET' ? res.body && typeof res.body === 'object' : Array.isArray(res.body));
  if (!ok) {
    // Only the description, scrubbed: the bridge can quote the URL, key and all.
    const key = getStored().app_key;
    const detail = String(errors[0]?.error.description || `HTTP ${res.status}`).split(key).join('***');
    throw bridgeError('BRIDGE_ERROR', `Bryggan svarade med fel: ${detail}`);
  }
  return res.body;
}

const renameDevice = (id, name) => api('PUT', `/device/${id}`, { metadata: { name } });

const getRooms = () => api('GET', '/room');
const getDevices = () => api('GET', '/device');
const getLights = () => api('GET', '/light');
const getScenes = () => api('GET', '/scene');
const getZigbee = () => api('GET', '/zigbee_connectivity');
// Replaces the whole list of what is in the room.
const setRoomChildren = (id, children) => api('PUT', `/room/${id}`, { children });

// Devices the bridge has lost contact with (usually: no mains power). It still
// reports their last known state, so without this they look perfectly normal.
async function unreachableDevices() {
  const list = await getZigbee();
  return new Set(list.filter((z) => z.status !== 'connected').map((z) => z.owner?.rid));
}
const setGroupedLight = (id, state) => api('PUT', `/grouped_light/${id}`, state);
const setLight = (id, state) => api('PUT', `/light/${id}`, state);

// Native bridge routines/automations (created by the Hue app or accessories).
// We read them, toggle them, and take a removed lamp out of them (lamps.js).
const getBehaviors = () => api('GET', '/behavior_instance');
const setBehaviorEnabled = (id, enabled) =>
  api('PUT', `/behavior_instance/${id}`, { enabled: !!enabled });
const setBehaviorConfig = (id, configuration) => api('PUT', `/behavior_instance/${id}`, { configuration });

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

// How many lamps each room has, how many of them the bridge cannot reach, and
// how many of the others are lit: Map(roomId -> { lights, unreachable, lit }).
async function roomReach(rooms) {
  const [devices, lost, lights] = await Promise.all([getDevices(), unreachableDevices(), getLights()]);
  const lamps = new Set(
    devices.filter((d) => (d.services || []).some((s) => s.rtype === 'light')).map((d) => d.id));
  const lit = new Set(lights.filter((l) => l.on?.on && !lost.has(l.owner?.rid)).map((l) => l.owner?.rid));
  return new Map(rooms.map((room) => {
    const ids = (room.children || []).map((c) => c.rid).filter((id) => lamps.has(id));
    return [room.id, { lights: ids.length, unreachable: ids.filter((id) => lost.has(id)).length, lit: ids.filter((id) => lit.has(id)).length }];
  }));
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
  getScenes,
  getZigbee,
  setRoomChildren,
  unreachableDevices,
  setGroupedLight,
  setLight,
  getBehaviors,
  setBehaviorEnabled,
  setBehaviorConfig,
  behaviorsForRoom,
  isDeviceTriggered,
  roomReach,
  roomGroupedLightId,
  lightRoomMap,
  apiV1,
  renameDevice,
  collectRids,
};
