const cron = require('node-cron');
const db = require('./db');
const bridge = require('./hue/bridge');
const { buildState } = require('./hue/state');

// App-side scheduler. The Hue bridge no longer lets third parties install native
// schedules/behaviors, so we run our own: a once-a-minute tick fires any schedule
// whose time and weekday match now. Runs on the always-on NAS.

function currentSlot(date = new Date()) {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const iso = date.getDay() === 0 ? 7 : date.getDay(); // JS 0=Sun -> ISO 7
  return { time: `${hh}:${mm}`, iso, stamp: `${date.toDateString()} ${hh}:${mm}` };
}

async function tick(now = new Date()) {
  if (!bridge.isPaired()) return;
  const slot = currentSlot(now);
  const rows = db.prepare('SELECT * FROM schedules WHERE enabled = 1 AND time = ?').all(slot.time);
  for (const s of rows) {
    if (!s.days.split(',').map(Number).includes(slot.iso)) continue;
    if (s.last_fired === slot.stamp) continue; // guard against double-fire in the same minute
    db.prepare('UPDATE schedules SET last_fired = ? WHERE id = ?').run(slot.stamp, s.id);
    fire(s).catch((err) =>
      console.error(`Schema ${s.id} (${s.name}) misslyckades:`, err.message)
    );
  }
}

// Apply a schedule's action to its room now. Exposed so the API can test-run it.
async function fire(schedule) {
  const action = typeof schedule.action === 'string' ? JSON.parse(schedule.action || '{}') : schedule.action || {};
  const rooms = await bridge.getRooms();
  const room = rooms.find((r) => r.id === schedule.hue_room_id);
  if (!room) throw new Error('rummet finns inte längre på bryggan');
  const groupId = bridge.roomGroupedLightId(room);
  if (!groupId) throw new Error('rummet saknar styrbar grupplampa');

  const wantsFade =
    typeof action.durationMs === 'number' && action.durationMs > 0 && action.on !== false;
  if (wantsFade) {
    // Start fully dim and lit, then ramp to target — a real sunrise even from off.
    await bridge.setGroupedLight(groupId, { on: { on: true }, dimming: { brightness: 1 } });
    const ramp = { ...action };
    delete ramp.on; // already on
    await bridge.setGroupedLight(groupId, buildState(ramp));
  } else {
    await bridge.setGroupedLight(groupId, buildState(action));
  }
}

function start() {
  cron.schedule('* * * * *', () => tick().catch((e) => console.error('Scheduler-tick fel:', e.message)));
  console.log('Scheduler igång (kontroll varje minut)');
}

module.exports = { start, tick, fire, currentSlot };
