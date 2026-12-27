process.env.TZ = 'Europe/Stockholm';
const test = require('node:test');
const assert = require('node:assert/strict');
require('./helpers').useTempDb();

const db = require('../src/db');
const client = require('../src/hue/client');
const log = require('../src/contactLog');

const at = (s) => new Date(s).getTime();
const seen = (time, a, b = true) => log.record([{ id: 'a', reachable: a }, { id: 'b', reachable: b }], at(time));
const count = (table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
const wipe = () => ['lamp_outages', 'lamp_days'].forEach((t) => db.prepare(`DELETE FROM ${t}`).run());

test('the first check dates lamps already gone by their last firmware install', async () => {
  db.prepare("INSERT INTO bridge (id, bridgeid, ip, app_key) VALUES (1, 'abc', '192.0.2.1', 'key')").run();
  const data = {
    '/device': [{ id: 'a', id_v1: '/lights/1', services: [{ rtype: 'light' }] },
      { id: 'sw', services: [{ rtype: 'button' }] }],
    '/zigbee_connectivity': [{ owner: { rid: 'a' }, status: 'connectivity_issue' }, { owner: { rid: 'sw' }, status: 'connectivity_issue' }],
  };
  client.clip = async (ip, key, path) => ({ status: 200, body: { data: data[path] } });
  client.v1 = async () => ({ status: 200, body: { 1: { swupdate: { lastinstall: '2026-01-02T03:04:05' } } } });
  await log.check(new Date('2026-03-01T12:00:00Z'));
  assert.deepEqual([...log.current()], [['a', { lastSeen: at('2026-01-02T03:04:05Z'), lostAt: at('2026-03-01T12:00:00Z') }]]);
  data['/device'] = []; // an empty answer must not close anything
  await log.check(new Date('2026-03-01T12:05:00Z'));
  assert.equal(log.current().size, 1);
  wipe();
});

test('only changes are stored, with the last time the lamp was seen', () => {
  seen('2026-03-02T10:00:00', true);
  seen('2026-03-02T10:05:00', false);
  seen('2026-03-02T10:10:00', false);
  assert.deepEqual(log.current().get('a'), { lastSeen: at('2026-03-02T10:00:00'), lostAt: at('2026-03-02T10:05:00') });
  seen('2026-03-02T10:15:00', true);
  assert.equal(log.current().size, 0);
  assert.equal(count('lamp_outages'), 1);
  assert.equal(log.history('a').recent[0].backAt, at('2026-03-02T10:15:00'));
  wipe();
});

test('old outages shrink to days, whole or partial, and are not counted twice', () => {
  seen('2026-03-02T12:00:00', true);
  seen('2026-03-02T18:00:00', false);
  seen('2026-03-05T06:00:00', true);
  log.prune(new Date('2026-03-20T03:00:00'));
  assert.equal(count('lamp_days'), 0); // still within the detailed period
  for (const day of ['2026-05-01', '2026-05-01', '2026-05-02']) log.prune(new Date(`${day}T03:00:00`));
  assert.equal(count('lamp_outages'), 0);
  assert.deepEqual(db.prepare('SELECT day, minutes FROM lamp_days ORDER BY day').all(), [
    { day: '2026-03-02', minutes: 360 }, { day: '2026-03-03', minutes: 1440 },
    { day: '2026-03-04', minutes: 1440 }, { day: '2026-03-05', minutes: 360 }]);
  assert.deepEqual(log.history('a').days, [
    { from: '2026-03-05', to: '2026-03-05', whole: false },
    { from: '2026-03-03', to: '2026-03-04', whole: true },
    { from: '2026-03-02', to: '2026-03-02', whole: false }]);
  wipe();
});

test('a lamp that stays gone keeps its start, gains days once each, across DST', () => {
  seen('2026-03-20T00:00:00', false);
  for (let d = 1; d <= 60; d++) log.prune(new Date(2026, 3, d, 3));
  const rows = db.prepare('SELECT day, minutes FROM lamp_days ORDER BY day').all();
  assert.equal(rows[0].day, '2026-03-20');
  assert.equal(rows.at(-1).day, '2026-04-29'); // 30 days before 30 May
  assert.equal(rows.find((r) => r.day === '2026-03-29').minutes, 1380);
  assert.ok(rows.every((r) => r.minutes <= 1440));
  assert.deepEqual(log.history('a').days, [{ from: '2026-03-20', to: '2026-04-29', whole: true }]);
  assert.equal(log.current().get('a').lostAt, at('2026-03-20T00:00:00'));
  wipe();
});

test('everything older than three years is deleted', () => {
  const add = db.prepare('INSERT INTO lamp_days VALUES (?, ?, 1440)');
  add.run('a', '2023-04-30');
  add.run('a', '2023-05-01');
  log.prune(new Date('2026-05-01T03:00:00'));
  assert.deepEqual(db.prepare('SELECT day FROM lamp_days').all(), [{ day: '2023-05-01' }]);
  wipe();
});
