const db = require('./db');
const bridge = require('./hue/bridge');
const { buildState } = require('./hue/state');
const finder = require('./finder');
const shows = require('./shows');

// App-side scheduler: a periodic check fires every schedule that has come due.
// Runs on the always-on NAS.
//
// A schedule stays due for GRACE_MS after its time, and is only marked as fired
// once the bridge has accepted it. So a check that was missed (restart, busy
// host) or a bridge that did not answer leads to a late wake-up, not a lost one.

const TICK_MS = 30 * 1000;
const GRACE_MS = 10 * 60 * 1000;
const FADE_SETTLE_MS = 500;

const inFlight = new Set();
let timer = null;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isoDay = (date) => (date.getDay() === 0 ? 7 : date.getDay()); // JS 0=Sun -> ISO 7

function currentSlot(date = new Date()) {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return { time: `${hh}:${mm}`, iso: isoDay(date), stamp: `${date.toDateString()} ${hh}:${mm}` };
}

// The stamp of the occurrence of a schedule that is due at `now`, or null.
// Yesterday is checked too, so a time just before midnight is not lost when the
// check lands after it.
function dueStamp(schedule, now = new Date()) {
  const [hh, mm] = schedule.time.split(':').map(Number);
  const days = String(schedule.days).split(',').map(Number);
  for (const daysBack of [0, 1]) {
    const at = new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysBack, hh, mm, 0, 0);
    const age = now - at;
    if (age < 0 || age > GRACE_MS) continue;
    if (!days.includes(isoDay(at))) continue;
    return `${at.toDateString()} ${schedule.time}`;
  }
  return null;
}

async function tick(now = new Date()) {
  if (!bridge.isPaired()) return;
  const rows = db.prepare('SELECT * FROM schedules WHERE enabled = 1').all();
  await Promise.all(
    rows.map(async (s) => {
      const stamp = dueStamp(s, now);
      if (!stamp || s.last_fired === stamp || inFlight.has(s.id)) return;
      inFlight.add(s.id);
      try {
        await fire(s);
        db.prepare('UPDATE schedules SET last_fired = ? WHERE id = ?').run(stamp, s.id);
      } catch (err) {
        console.error(`Schema ${s.id} (${s.name}) misslyckades, nytt försök vid nästa kontroll:`, err.message);
      } finally {
        inFlight.delete(s.id);
      }
    })
  );
}

// Mark an occurrence that has already passed as handled. Called when a schedule
// is created or edited, so that saving "07:00" at 07:05 waits for tomorrow
// instead of firing at once.
function skipPassedSlot(scheduleId, now = new Date()) {
  const s = db.prepare('SELECT * FROM schedules WHERE id = ?').get(scheduleId);
  const stamp = s && dueStamp(s, now);
  if (stamp) db.prepare('UPDATE schedules SET last_fired = ? WHERE id = ?').run(stamp, s.id);
}

// Apply a schedule's action to its room now. Exposed so the API can test-run it.
async function fire(schedule) {
  const action = typeof schedule.action === 'string' ? JSON.parse(schedule.action || '{}') : schedule.action || {};
  const rooms = await bridge.getRooms();
  const room = rooms.find((r) => r.id === schedule.hue_room_id);
  if (!room) throw new Error('rummet finns inte längre på bryggan');
  const groupId = bridge.roomGroupedLightId(room);
  if (!groupId) throw new Error('rummet saknar styrbar grupplampa');

  await finder.yieldAll(); // a blinking lamp must not undo what we set now
  const ended = await shows.yieldRoom(room.id); // shows in other rooms keep running

  const wantsFade =
    typeof action.durationMs === 'number' && action.durationMs > 0 && action.on !== false;
  if (wantsFade) {
    // Start fully dim and lit, then ramp to target — a real sunrise even from off.
    await bridge.setGroupedLight(groupId, { on: { on: true }, dimming: { brightness: 1 } });
    // The bridge takes about one group command per second; give the first one
    // time to reach the lamps before the ramp is sent.
    await sleep(FADE_SETTLE_MS);
    const ramp = { ...action };
    delete ramp.on; // already on
    await bridge.setGroupedLight(groupId, buildState(ramp));
  } else {
    const state = buildState(action);
    await bridge.setGroupedLight(groupId, state);
    if (!state.dimming) await shows.relevel(ended);
  }
}

function start() {
  const run = () => tick().catch((e) => console.error('Scheduler-tick fel:', e.message));
  run(); // catch up at once on anything that came due while the app was down
  timer = setInterval(run, TICK_MS);
  console.log(`Scheduler igång (kontroll var ${TICK_MS / 1000}:e sekund)`);
}

function stop() {
  clearInterval(timer);
  timer = null;
}

module.exports = { start, stop, tick, fire, currentSlot, dueStamp, skipPassedSlot, GRACE_MS };
