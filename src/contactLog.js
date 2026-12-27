const db = require('./db');
const bridge = require('./hue/bridge');

// Remembers when the bridge lost and regained contact with each lamp; the
// bridge itself only knows the state right now.
//
// Kept in three steps: exact times for DETAIL_DAYS, then only how much of each
// day a lamp was gone, and nothing after KEEP_YEARS. An outage that is still
// going on keeps its start time, however old.

const POLL_MS = 5 * 60 * 1000;
const SAVE_CHECK_MS = 30 * 60 * 1000;
const DETAIL_DAYS = 30;
const KEEP_YEARS = 3;
const WHOLE_DAY_MIN = 23 * 60 - 2 * (POLL_MS / 60000); // a DST day is 23 h

let timer = null;
let lastCheck; // when all lamps were last seen; undefined = not loaded yet
let savedCheck = 0;
let prunedDay = '';

const pad = (n) => String(n).padStart(2, '0');
const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const midnight = (d, plusDays = 0) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + plusDays);

function loadCheck() {
  if (lastCheck === undefined) {
    lastCheck = db.prepare('SELECT at FROM lamp_check WHERE id = 1').get()?.at ?? null;
  }
  return lastCheck;
}

// Written now and then rather than on every check, to let the disk rest.
function saveCheck() {
  if (!lastCheck || lastCheck === savedCheck) return;
  db.prepare('INSERT INTO lamp_check (id, at) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET at = excluded.at').run(lastCheck);
  savedCheck = lastCheck;
}

// lamps: [{ id, reachable }]. firstSeen(id) gives the best known time of contact
// for a lamp that is already gone the first time we ever look.
const record = db.transaction((lamps, now, firstSeen = () => null) => {
  const before = loadCheck();
  const open = new Map(
    db.prepare('SELECT id, device_id FROM lamp_outages WHERE back_at IS NULL').all().map((o) => [o.device_id, o.id]));
  const lost = db.prepare('INSERT INTO lamp_outages (device_id, last_seen, lost_at) VALUES (?, ?, ?)');
  const back = db.prepare('UPDATE lamp_outages SET back_at = ? WHERE id = ?');
  for (const lamp of lamps) {
    if (!lamp.reachable && !open.has(lamp.id)) lost.run(lamp.id, before ?? firstSeen(lamp.id), now);
    if (!lamp.reachable) open.delete(lamp.id);
  }
  // What is left has contact again, or has been removed from the bridge.
  for (const id of open.values()) back.run(now, id);
  lastCheck = now;
});

const prune = db.transaction((now = new Date()) => {
  const cutoff = midnight(now, -DETAIL_DAYS).getTime();
  const add = db.prepare(`INSERT INTO lamp_days (device_id, day, minutes) VALUES (?, ?, ?)
    ON CONFLICT(device_id, day) DO UPDATE SET minutes = minutes + excluded.minutes`);
  for (const o of db.prepare('SELECT * FROM lamp_outages WHERE lost_at < ?').all(cutoff)) {
    // rolled_to marks how much of a long outage is already in the day table.
    const end = Math.min(o.back_at ?? cutoff, cutoff);
    let from = Math.max(o.lost_at, o.rolled_to ?? 0);
    while (from < end) {
      const day = new Date(from);
      const to = Math.min(midnight(day, 1).getTime(), end);
      add.run(o.device_id, dayKey(day), Math.round((to - from) / 60000));
      from = to;
    }
    if (o.back_at !== null && o.back_at <= cutoff) db.prepare('DELETE FROM lamp_outages WHERE id = ?').run(o.id);
    else db.prepare('UPDATE lamp_outages SET rolled_to = ? WHERE id = ?').run(cutoff, o.id);
  }
  const oldest = new Date(now.getFullYear() - KEEP_YEARS, now.getMonth(), now.getDate());
  db.prepare('DELETE FROM lamp_days WHERE day < ?').run(dayKey(oldest));
});

// A firmware update needs contact, so its date is the oldest proof we can get.
async function installTimes(devices) {
  const lights = await bridge.apiV1('GET', '/lights');
  return new Map(devices.map((d) => {
    const at = lights[/^\/lights\/(\w+)$/.exec(d.id_v1 || '')?.[1]]?.swupdate?.lastinstall;
    return [d.id, at ? Date.parse(`${at}Z`) || null : null]; // UTC without saying so
  }));
}

async function check(now = new Date()) {
  if (!bridge.isPaired()) return;
  const [devices, unreachable] = await Promise.all([bridge.getDevices(), bridge.unreachableDevices()]);
  const lamps = devices.filter((d) => (d.services || []).some((s) => s.rtype === 'light'));
  if (!lamps.length) return; // an empty answer is not news about the lamps
  const seeds = loadCheck() === null ? await installTimes(lamps).catch(() => new Map()) : new Map();
  record(lamps.map((d) => ({ id: d.id, reachable: !unreachable.has(d.id) })), now.getTime(),
    (id) => seeds.get(id) ?? null);
  if (now.getTime() - savedCheck >= SAVE_CHECK_MS) saveCheck();
  if (prunedDay !== dayKey(now)) {
    prune(now);
    prunedDay = dayKey(now);
  }
}

// Outages in progress: Map(device id -> { lastSeen, lostAt }).
const current = () => new Map(
  db.prepare('SELECT device_id, last_seen, lost_at FROM lamp_outages WHERE back_at IS NULL').all()
    .map((o) => [o.device_id, { lastSeen: o.last_seen, lostAt: o.lost_at }]));

// Runs of similar days become one entry: { from, to, whole }.
function groupDays(rows) {
  const out = [];
  for (const { day, minutes } of rows) {
    const whole = minutes >= WHOLE_DAY_MIN;
    const last = out.at(-1);
    const next = last && dayKey(midnight(new Date(`${last.to}T12:00:00`), 1));
    if (last && last.whole === whole && next === day) last.to = day;
    else out.push({ from: day, to: day, whole });
  }
  return out.reverse();
}

function history(deviceId) {
  return {
    detailDays: DETAIL_DAYS,
    keepYears: KEEP_YEARS,
    recent: db.prepare('SELECT last_seen, lost_at, back_at FROM lamp_outages WHERE device_id = ? ORDER BY lost_at DESC')
      .all(deviceId).map((o) => ({ lastSeen: o.last_seen, lostAt: o.lost_at, backAt: o.back_at })),
    days: groupDays(db.prepare('SELECT day, minutes FROM lamp_days WHERE device_id = ? ORDER BY day').all(deviceId)),
  };
}

function start() {
  const run = () => check().catch((e) => console.error('Kontaktkontrollen misslyckades:', e.message));
  run();
  timer = setInterval(run, POLL_MS);
}

function stop() {
  clearInterval(timer);
  timer = null;
  saveCheck();
}

module.exports = { start, stop, check, record, prune, current, history, groupDays, POLL_MS };
