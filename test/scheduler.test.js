const test = require('node:test');
const assert = require('node:assert/strict');
require('./helpers').useTempDb();

const db = require('../src/db');
const bridge = require('../src/hue/bridge');
const scheduler = require('../src/scheduler');

const ALL_DAYS = '1,2,3,4,5,6,7';
const at = (h, m, s = 0) => new Date(2026, 11, 28, h, m, s); // Monday 28 Dec 2026

test('dueStamp: due from its minute until the grace period ends', () => {
  const s = { time: '06:45', days: ALL_DAYS };
  assert.equal(scheduler.dueStamp(s, at(6, 44, 59)), null);
  assert.equal(scheduler.dueStamp(s, at(6, 45, 0)), 'Mon Dec 28 2026 06:45');
  assert.equal(scheduler.dueStamp(s, at(6, 52, 30)), 'Mon Dec 28 2026 06:45');
  assert.equal(scheduler.dueStamp(s, at(6, 55, 1)), null);
});

test('dueStamp: respects weekdays, using the day the schedule belongs to', () => {
  assert.equal(scheduler.dueStamp({ time: '06:45', days: '2,3' }, at(6, 45)), null);
  // 23:58 on Sunday, checked 00:03 on Monday: still Sunday's occurrence.
  const late = { time: '23:58', days: '7' };
  assert.equal(scheduler.dueStamp(late, at(0, 3)), 'Sun Dec 27 2026 23:58');
  assert.equal(scheduler.dueStamp({ time: '23:58', days: '1' }, at(0, 3)), null);
});

// --- tick against a stubbed bridge ------------------------------------------

db.prepare("INSERT INTO bridge (id, bridgeid, ip, app_key) VALUES (1, 'abc', '192.0.2.1', 'key')").run();
const userId = db.prepare("SELECT id FROM users WHERE role = 'admin'").get().id;
const calls = [];
let failing = false;
bridge.getRooms = async () => {
  if (failing) throw new Error('bryggan svarar inte');
  return [{ id: 'room-1', services: [{ rtype: 'grouped_light', rid: 'group-1' }] }];
};
bridge.setGroupedLight = async (id, state) => {
  calls.push({ id, state });
};

function addSchedule(time, action = { on: true, brightness: 80 }) {
  return db
    .prepare(
      "INSERT INTO schedules (user_id, name, hue_room_id, time, days, action) VALUES (?, 'test', 'room-1', ?, ?, ?)"
    )
    .run(userId, time, ALL_DAYS, JSON.stringify(action)).lastInsertRowid;
}
const lastFired = (id) => db.prepare('SELECT last_fired FROM schedules WHERE id = ?').get(id).last_fired;
const reset = () => {
  db.prepare('DELETE FROM schedules').run();
  calls.length = 0;
  failing = false;
};

test('tick fires a due schedule exactly once', async () => {
  reset();
  const id = addSchedule('07:00');
  await scheduler.tick(at(6, 59, 30));
  assert.equal(calls.length, 0);
  await scheduler.tick(at(7, 0, 0));
  await scheduler.tick(at(7, 0, 30));
  await scheduler.tick(at(7, 1, 0));
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { id: 'group-1', state: { on: { on: true }, dimming: { brightness: 80 } } });
  assert.equal(lastFired(id), 'Mon Dec 28 2026 07:00');
});

test('tick catches up when the exact minute was missed', async () => {
  reset();
  addSchedule('07:00');
  await scheduler.tick(at(7, 4, 10)); // app was down 06:59–07:04
  assert.equal(calls.length, 1);
});

test('tick retries after a bridge failure instead of dropping the wake-up', async () => {
  reset();
  const id = addSchedule('07:00');
  failing = true;
  await scheduler.tick(at(7, 0, 0));
  assert.equal(calls.length, 0);
  assert.equal(lastFired(id), null);
  failing = false;
  await scheduler.tick(at(7, 0, 30));
  assert.equal(calls.length, 1);
  assert.equal(lastFired(id), 'Mon Dec 28 2026 07:00');
});

test('a fade starts dim and then ramps to the target', async () => {
  reset();
  addSchedule('07:00', { brightness: 100, durationMs: 600000 });
  await scheduler.tick(at(7, 0, 0));
  assert.deepEqual(calls, [
    { id: 'group-1', state: { on: { on: true }, dimming: { brightness: 1 } } },
    { id: 'group-1', state: { dimming: { brightness: 100 }, dynamics: { duration: 600000 } } },
  ]);
});

test('skipPassedSlot stops a just-saved schedule from firing for a time already passed', async () => {
  reset();
  const id = addSchedule('07:00');
  scheduler.skipPassedSlot(id, at(7, 5));
  await scheduler.tick(at(7, 5, 30));
  assert.equal(calls.length, 0);
});

test('a schedule ends the shows in its own room only', async () => {
  const shows = require('../src/shows');
  const rooms = [];
  const plain = shows.yieldRoom;
  shows.yieldRoom = async (id) => { rooms.push(id); return []; };
  try {
    await scheduler.fire({ hue_room_id: 'room-1', action: { on: true } });
    assert.deepEqual(rooms, ['room-1']);
  } finally {
    shows.yieldRoom = plain;
  }
});
