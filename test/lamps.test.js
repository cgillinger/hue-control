const test = require('node:test');
const assert = require('node:assert/strict');
require('./helpers').useTempDb();

const db = require('../src/db');
const client = require('../src/hue/client');
const lamps = require('../src/lamps');
const finder = require('../src/finder');

db.prepare("INSERT INTO bridge (id, bridgeid, ip, app_key) VALUES (1, 'abc', '192.0.2.1', 'key')").run();

const FAST = { pollMs: 2, polls: 3, attempts: 2 };
const BLINK = { intervalMs: 5, blinks: 6 };
const ok = (data = []) => ({ status: 200, body: { errors: [], data } });
let home;
let writes;

function lamp(n, name, serial, status = 'connected', on = true) {
  home.device.push({ id: `dev${n}`, metadata: { name }, services: [{ rtype: 'light', rid: `light${n}` }] });
  home.light.push({ id: `light${n}`, id_v1: `/lights/${n}`, on: { on }, dimming: { brightness: 50 }, metadata: { name } });
  const mac = `00:11:22:33:44:${serial.toLowerCase().match(/../g).join(':')}`;
  home.zigbee_connectivity.push({ owner: { rid: `dev${n}` }, status, mac_address: mac });
}

test.beforeEach(() => {
  home = { device: [], light: [], zigbee_connectivity: [], scene: [], behavior_instance: [], room: [] };
  writes = [];
  lamp(1, 'Lampa A', 'AAAA01');
  lamp(2, 'Lampa B', 'AAAA02', 'connectivity_issue');
  home.device.push({ id: 'dev-switch', metadata: { name: 'Knapp' }, services: [{ rtype: 'button', rid: 'b' }] });
  home.room.push({ id: 'room1', metadata: { name: 'Köket' }, children: [{ rid: 'dev1', rtype: 'device' }] });
  home.scene.push({ metadata: { name: 'Mys' }, group: { rid: 'room1' }, actions: [{ target: { rid: 'light1', rtype: 'light' } }] });
  client.probe = async () => null;
  client.clip = async (ip, key, path, { method = 'GET', body } = {}) => {
    const [, type, id] = path.split('/');
    if (method === 'GET') return ok(home[type]);
    writes.push({ method, path, body });
    if (type === 'light') home.light.find((l) => l.id === id).on = body.on;
    if (type === 'room') home.room.find((r) => r.id === id).children = body.children;
    if (type === 'device') home.device.find((d) => d.id === id).metadata.name = body.metadata.name;
    return ok();
  };
  client.v1 = async (ip, key, path, { method, body }) => {
    writes.push({ method, path, body });
    return { status: 200, body: [{ success: {} }] };
  };
});

test('lists lamps only, lost ones first, with serial, room and what uses them', async () => {
  const list = await lamps.list();
  assert.deepEqual(list.map((l) => [l.name, l.serial, l.reachable, l.room?.name]), [
    ['Lampa B', 'AAAA02', false, undefined], ['Lampa A', 'AAAA01', true, 'Köket']]);
  assert.deepEqual(list[1].usedBy, ['scenen Mys (Köket)']);
});

test('serial numbers are cleaned, and nonsense is refused', () => {
  assert.equal(lamps.cleanSerial(' bc3 ddO '), 'BC3DD0');
  for (const bad of ['', '12345', '1234567', 'GGGGGG', null]) {
    assert.throws(() => lamps.cleanSerial(bad), (e) => e.code === 'INVALID');
  }
});

test('adding searches, names the lamp and puts it in the room without losing the others', async () => {
  const plain = client.v1;
  client.v1 = async (...a) => { lamp(3, 'Hue lamp', 'BBBB03'); return plain(...a); };
  assert.equal((await lamps.add({ serial: 'bbbb03', name: ' Ny ', roomId: 'room1' }, FAST)).state, 'searching');
  await assert.rejects(lamps.add({ serial: 'BBBB04', name: 'X' }, FAST), (e) => e.code === 'BUSY');
  await lamps.current().done;
  assert.equal(lamps.status().state, 'added');
  assert.deepEqual(writes[0], { method: 'POST', path: '/lights', body: { deviceid: ['BBBB03'] } });
  assert.equal(home.device.at(-1).metadata.name, 'Ny');
  assert.deepEqual(home.room[0].children.map((c) => c.rid), ['dev1', 'dev3']);
});

test('a lamp that never answers changes nothing', async () => {
  await lamps.add({ serial: 'BBBB05', name: 'Ny' }, FAST);
  await lamps.current().done;
  assert.equal(lamps.status().state, 'not_found');
  assert.deepEqual(writes.map((w) => w.method), ['POST', 'POST']);
});

test('a known serial, bad name or unknown room is refused before searching', async () => {
  await assert.rejects(lamps.add({ serial: 'AAAA01', name: 'X' }, FAST), (e) => e.code === 'EXISTS' && /Lampa A i Köket/.test(e.message));
  await assert.rejects(lamps.add({ serial: 'BBBB06', name: ' ' }, FAST), (e) => e.code === 'INVALID');
  await assert.rejects(lamps.add({ serial: 'BBBB06', name: 'X', roomId: 'nope' }, FAST), (e) => e.code === 'INVALID');
  assert.equal(writes.length, 0);
});

test('removing deletes that lamp only; switches and unknown ids are refused', async () => {
  await lamps.remove('dev2');
  assert.deepEqual(writes, [{ method: 'DELETE', path: '/lights/2', body: undefined }]);
  await assert.rejects(lamps.remove('dev-switch'), (e) => e.code === 'NOT_FOUND');
  await assert.rejects(lamps.remove('nope'), (e) => e.code === 'NOT_FOUND');
  assert.equal(writes.length, 1);
});

const states = () => writes.map((w) => w.body.on.on);
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

test('find blinks at a steady pace and restores the lamp', async () => {
  assert.equal(await finder.start('light1', BLINK), 30);
  await pause(120);
  assert.deepEqual(states(), [false, true, false, true, false, true, true]);
  assert.equal(await finder.start('nope', BLINK), null);
});

test('a lamp that was off ends up off when stopped early', async () => {
  home.light[0].on = { on: false };
  await finder.start('light1', { intervalMs: 50, blinks: 100 });
  await pause(10);
  await finder.stop('light1');
  assert.deepEqual(states(), [true, false]);
  await pause(80);
  assert.equal(writes.length, 2);
});

test('another command takes over: the blinking ends and restores nothing', async () => {
  await finder.start('light1', { intervalMs: 50, blinks: 100 });
  await pause(10);
  await finder.yieldAll();
  assert.deepEqual(states(), [false]);
});
