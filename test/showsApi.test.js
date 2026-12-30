const test = require('node:test');
const assert = require('node:assert/strict');
require('./helpers').useTempDb();
const { createMock, BRIDGE_ID, APP_KEY } = require('./mockBridge');

// The HTTP contract, against the mock bridge and with real permissions.
const mock = createMock();
let server;
let base;
let cookie;
let db;
let shows;

test.before(async () => {
  process.env.HUE_BRIDGE_PORT = String(await mock.start());
  db = require('../src/db');
  shows = require('../src/shows');
  const express = require('express');
  const app = express();
  app.use(require('cookie-parser')(), express.json());
  app.use('/api/hue', require('../src/routes/hue'));
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}/api/hue`;
  db.prepare("INSERT INTO bridge (id, bridgeid, ip, app_key) VALUES (1, ?, '127.0.0.1', ?)").run(BRIDGE_ID, APP_KEY);
  const kid = db.prepare("INSERT INTO users (name, pin, role) VALUES ('Kid', 'x', 'child')").run().lastInsertRowid;
  db.prepare("INSERT INTO user_rooms (user_id, hue_room_id) VALUES (?, 'mine')").run(kid);
  cookie = `hue_token=${require('jsonwebtoken').sign({ id: kid }, process.env.JWT_SECRET)}`;

  const lamp = (n) => ({ id: `light${n}`, owner: { rid: `dev${n}` }, on: { on: true }, dimming: { brightness: 50 },
    color: { xy: { x: 0.3, y: 0.3 } }, metadata: { name: `L${n}` } });
  Object.assign(mock.data.v2, {
    light: [lamp(1), lamp(2), { ...lamp(3), color: undefined, metadata: { archetype: 'plug' } }],
    device: [1, 2, 3].map((n) => ({ id: `dev${n}`, services: [{ rtype: 'light', rid: `light${n}` }] })),
    room: [
      { id: 'mine', services: [{ rtype: 'grouped_light', rid: 'g1' }], children: [{ rtype: 'device', rid: 'dev1' }, { rtype: 'device', rid: 'dev3' }] },
      { id: 'sisters', services: [], children: [{ rtype: 'device', rid: 'dev2' }] },
    ],
    grouped_light: [{ id: 'g1' }],
    scene: [],
  });
});

test.after(async () => {
  await shows.stopAll();
  server.close();
  server.closeAllConnections();
  mock.stop();
});

async function call(method, url, body) {
  const res = await fetch(base + url, {
    method,
    headers: { Cookie: cookie, ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}

test('contract: start, list, stop, and the refusals', async () => {
  const list = async () => (await call('GET', '/rooms/mine/lights')).json;
  assert.deepEqual((await list()).map((l) => [l.shows.length, l.show]), [[5, null], [0, null]]);
  assert.equal((await call('POST', '/lights/light1/show', { show: 'disco' })).status, 400);
  assert.equal((await call('POST', '/lights/light3/show', { show: 'thunder' })).status, 409);
  assert.deepEqual(await call('POST', '/lights/light1/show', { show: 'lava' }), { status: 200, json: { durationMs: 7200000 } });
  assert.equal((await list())[0].show, 'lava');
  assert.deepEqual(await call('DELETE', '/lights/light1/show'), { status: 200, json: { ok: true } });
  assert.equal((await list())[0].show, null);
});

test('rule 3 over HTTP: a command to the lamp or the room ends the show', async () => {
  for (const url of ['/lights/light1', '/rooms/mine']) {
    await call('POST', '/lights/light1/show', { show: 'lava' });
    assert.equal((await call('PUT', url, { brightness: 33 })).status, 200);
    assert.equal(shows.running('light1'), null);
  }
});

test('a child cannot start or stop a show in another room; an unknown lamp is 404 for an admin', async () => {
  assert.equal((await call('POST', '/lights/light2/show', { show: 'lava' })).status, 403);
  assert.equal((await call('DELETE', '/lights/light2/show')).status, 403);
  db.prepare("UPDATE users SET role = 'admin' WHERE name = 'Kid'").run();
  assert.equal((await call('POST', '/lights/nope/show', { show: 'lava' })).status, 404);
  db.prepare("UPDATE users SET role = 'child' WHERE name = 'Kid'").run();
});

test('a command without a brightness gives the lamp back the one from before the show', async () => {
  const lamp = mock.data.v2.light[0];
  for (const [url, body] of [
    ['/lights/light1', { on: true, color: { x: 0.2, y: 0.1 } }],
    ['/lights/light1', { on: false }],
    ['/rooms/mine', { on: false }],
  ]) {
    Object.assign(lamp, { on: { on: true }, dimming: { brightness: 50 } });
    await call('POST', '/lights/light1/show', { show: 'fireworks' });
    for (let i = 0; i < 100 && lamp.dimming.brightness === 50; i++) await new Promise((r) => setTimeout(r, 10));
    assert.notEqual(lamp.dimming.brightness, 50);
    assert.equal((await call('PUT', url, body)).status, 200);
    assert.equal(lamp.dimming.brightness, 50);
  }
});

test('the length can be chosen, from one minute to two hours', async () => {
  const start = async (durationMs) => (await call('POST', '/lights/light1/show', { show: 'lava', durationMs })).json.durationMs;
  assert.equal(await start(20 * 60000), 20 * 60000);
  const left = (await call('GET', '/rooms/mine/lights')).json[0].showLeftMs;
  assert.ok(left > 19 * 60000 && left <= 20 * 60000);
  assert.equal(await start(5), 60000);
  assert.equal(await start(1e12), 7200000);
  await call('DELETE', '/lights/light1/show');
});

test('each user has their own order; new lamps come last; a sister\'s room is refused', async () => {
  const ids = async () => (await call('GET', '/rooms/mine/lights')).json.map((l) => l.id);
  assert.deepEqual(await ids(), ['light1', 'light3']);
  assert.equal((await call('PUT', '/order/mine', { ids: ['light3'] })).status, 200);
  assert.deepEqual(await ids(), ['light3', 'light1']);
  assert.equal((await call('PUT', '/order/sisters', { ids: [] })).status, 403);
  assert.equal((await call('PUT', '/order/mine', { ids: 'x' })).status, 400);
});
