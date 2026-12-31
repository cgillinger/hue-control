const test = require('node:test');
const assert = require('node:assert/strict');
require('./helpers').useTempDb();
const { createMock, BRIDGE_ID, APP_KEY } = require('./mockBridge');

// Single lamps handed to a user: exactly those, and several bulbs as one lamp.
const mock = createMock();
const PIN = '1234';
let server;
let base;
let db;
let id;
let user;
let admin;

test.before(async () => {
  process.env.HUE_BRIDGE_PORT = String(await mock.start());
  db = require('../src/db');
  const express = require('express');
  const app = express();
  app.use(require('cookie-parser')(), express.json());
  app.use('/api/hue', require('../src/routes/hue'));
  app.use('/api/users', require('../src/routes/users'));
  app.use('/api/schedules', require('../src/routes/schedules'));
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}/api`;
  db.prepare("INSERT INTO bridge (id, bridgeid, ip, app_key) VALUES (1, ?, '127.0.0.1', ?)").run(BRIDGE_ID, APP_KEY);
  const lamp = (n, extra) => ({ id: `light${n}`, owner: { rid: `dev${n}` }, on: { on: true }, dimming: { brightness: 50 },
    metadata: { name: `L${n}` }, ...extra });
  Object.assign(mock.data.v2, {
    light: [lamp(1), lamp(2), lamp(3, { color: { xy: { x: 0.3, y: 0.3 } } }), lamp(4)],
    device: [1, 2, 3, 4].map((n) => ({ id: `dev${n}`, services: [{ rtype: 'light', rid: `light${n}` }] })),
    room: [{ id: 'kitchen', metadata: { name: 'Köket' }, services: [{ rtype: 'grouped_light', rid: 'g1' }],
      children: [1, 2, 3, 4].map((n) => ({ rtype: 'device', rid: `dev${n}` })) }],
    grouped_light: [{ id: 'g1' }],
    zigbee_connectivity: [],
    scene: [],
  });
  const token = (uid) => `hue_token=${require('jsonwebtoken').sign({ id: uid }, process.env.JWT_SECRET)}`;
  admin = token(db.prepare("SELECT id FROM users WHERE role = 'admin'").get().id);
  const made = await call(admin, 'POST', '/users', { name: 'Gäst', pin: PIN, tiles: [
    { name: 'Taklampa', lights: ['light1', 'light2'] }, { name: 'List', lights: ['light3'] }] });
  assert.equal(made.status, 201);
  id = made.json.id;
  user = token(id);
});

test.beforeEach(() => {
  mock.writes.length = 0;
  mock.data.v2.zigbee_connectivity = [];
});

test.after(async () => {
  await require('../src/shows').stopAll();
  await require('../src/finder').stopAll();
  server.close();
  server.closeAllConnections();
  mock.stop();
});

async function call(cookie, method, url, body) {
  const res = await fetch(base + url, {
    method,
    headers: { Cookie: cookie, ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}
const own = async () => (await call(user, 'GET', '/hue/rooms/own/lights')).json;
const written = () => mock.writes.map((w) => w.id).sort();

test('the user sees their own lamps and nothing else', async () => {
  const rooms = (await call(user, 'GET', '/hue/rooms')).json;
  assert.deepEqual(rooms.map((r) => [r.id, r.name, r.lights, r.lit]), [['own', 'Hemma', 2, 2]]);
  assert.deepEqual((await own()).map((l) => [l.name, l.hasColor]), [['Taklampa', false], ['List', true]]);
});

test('a command to a tile reaches all its lamps and no other', async () => {
  const [ceiling] = await own();
  assert.equal((await call(user, 'PUT', `/hue/lights/${ceiling.id}`, { on: false })).status, 200);
  assert.deepEqual(written(), ['light1', 'light2']);
  assert.equal((await own())[0].on, false);
  await call(user, 'PUT', `/hue/lights/${ceiling.id}`, { on: true });
});

test('one lamp failing does not stop the other; all failing is an error', async () => {
  const [ceiling] = await own();
  const fail = () => mock.failNext('PUT', /\/light\//);
  fail();
  assert.equal((await call(user, 'PUT', `/hue/lights/${ceiling.id}`, { on: true })).status, 200);
  fail();
  fail();
  assert.ok((await call(user, 'PUT', `/hue/lights/${ceiling.id}`, { on: true })).status >= 500);
});

test('rooms, other lamps and schedules are refused', async () => {
  for (const [method, url, body] of [
    ['PUT', '/hue/rooms/kitchen', { on: false }],
    ['GET', '/hue/rooms/kitchen/lights'],
    ['PUT', '/hue/lights/light4', { on: false }],
    ['PUT', '/hue/lights/tile-999', { on: false }],
    ['POST', '/hue/lights/light4/find'],
    ['POST', '/hue/lights/light4/show', { show: 'lava' }],
    ['GET', '/hue/lights'],
    ['POST', '/schedules', { name: 'x', roomId: 'kitchen', time: '07:00', days: [1] }],
    ['POST', '/schedules', { name: 'x', roomId: 'own', time: '07:00', days: [1] }],
  ]) assert.equal((await call(user, method, url, body)).status, 403, `${method} ${url}`);
  assert.deepEqual(written(), []);
});

test('another user cannot use the tile, and has no own lamps', async () => {
  const [ceiling] = await own();
  const other = (await call(admin, 'POST', '/users', { name: 'Annan', pin: PIN })).json.id;
  const cookie = `hue_token=${require('jsonwebtoken').sign({ id: other }, process.env.JWT_SECRET)}`;
  assert.equal((await call(cookie, 'PUT', `/hue/lights/${ceiling.id}`, { on: false })).status, 403);
  assert.equal((await call(cookie, 'GET', '/hue/rooms/own/lights')).status, 403);
  assert.deepEqual((await call(cookie, 'GET', '/hue/rooms')).json, []);
});

test('a tile blinks and runs a show on all its lamps', async () => {
  const [ceiling, strip] = await own();
  assert.equal((await call(user, 'POST', `/hue/lights/${ceiling.id}/find`)).json.durationMs, 30000);
  await call(user, 'DELETE', `/hue/lights/${ceiling.id}/find`);
  assert.deepEqual([...new Set(written())], ['light1', 'light2']);
  assert.equal((await call(user, 'POST', `/hue/lights/${strip.id}/show`, { show: 'lava' })).status, 200);
  assert.equal((await own())[1].show, 'lava');
  await call(user, 'DELETE', `/hue/lights/${strip.id}/show`);
  assert.equal((await own())[1].show, null);
});

test('a lost lamp is only shown as lost when the whole tile is', async () => {
  const lose = (...n) => { mock.data.v2.zigbee_connectivity = n.map((x) => ({ status: 'connectivity_issue', owner: { rid: `dev${x}` } })); };
  lose(1);
  assert.equal((await own())[0].reachable, true);
  lose(1, 2);
  assert.equal((await own())[0].reachable, false);
});

test('a lamp removed from the bridge leaves the tile, and an empty tile is hidden', async () => {
  const all = mock.data.v2.light;
  mock.data.v2.light = all.filter((l) => l.id !== 'light1' && l.id !== 'light3');
  const list = await own();
  assert.deepEqual(list.map((l) => l.name), ['Taklampa']);
  assert.equal((await call(user, 'PUT', `/hue/lights/${list[0].id}`, { on: true })).status, 200);
  assert.deepEqual(written(), ['light2']);
  mock.data.v2.light = all;
});

test('order and ids survive an edit; other edits leave the tiles alone; bad tiles are refused', async () => {
  const [a, b] = await own();
  assert.equal((await call(user, 'PUT', '/hue/order/own', { ids: [b.id, a.id] })).status, 200);
  assert.equal((await call(admin, 'PUT', `/users/${id}`, { pin: '5678' })).json.tiles.length, 2);
  const kept = [{ id: a.id, name: 'Tak', lights: ['light1', 'light2'] }, { id: b.id, name: 'List', lights: ['light3'] }];
  assert.equal((await call(admin, 'PUT', `/users/${id}`, { tiles: kept })).status, 200);
  assert.deepEqual((await own()).map((l) => [l.id, l.name]), [[b.id, 'List'], [a.id, 'Tak']]);
  for (const tiles of ['x', [{ name: '', lights: ['light1'] }], [{ name: 'x', lights: [] }], [null]]) {
    assert.equal((await call(admin, 'PUT', `/users/${id}`, { tiles })).status, 400);
  }
});

test('large sliders are off until an admin turns them on, and survive other changes', async () => {
  const dimmers = async () => (await call(admin, 'GET', '/users')).json.find((u) => u.id === id).dimmers;
  assert.equal(await dimmers(), false);
  assert.equal((await call(admin, 'PUT', `/users/${id}`, { dimmers: 'ja' })).status, 400);
  assert.equal((await call(admin, 'PUT', `/users/${id}`, { dimmers: true })).json.dimmers, true);
  await call(admin, 'PUT', `/users/${id}`, { name: 'Gäst' });
  assert.equal(await dimmers(), true);
});
