const test = require('node:test');
const assert = require('node:assert/strict');
require('./helpers').useTempDb();

const db = require('../src/db');
const client = require('../src/hue/client');
const bridge = require('../src/hue/bridge');

db.prepare("INSERT INTO bridge (id, bridgeid, ip, app_key) VALUES (1, 'abc', '192.0.2.1', 'key')").run();

function stub({ clip, probe }) {
  const seen = { clip: [], probe: [] };
  client.clip = async (ip, key, path, opts) => {
    seen.clip.push({ ip, path, method: opts?.method });
    return clip(seen.clip.length, ip);
  };
  client.probe = async (ip) => {
    seen.probe.push(ip);
    return probe ? probe(ip) : null;
  };
  return seen;
}

test('a normal call goes straight to the stored address, with no probe first', async () => {
  const seen = stub({ clip: () => ({ status: 200, body: { data: [{ id: 'r1' }] } }) });
  assert.deepEqual(await bridge.getRooms(), [{ id: 'r1' }]);
  assert.equal(seen.clip.length, 1);
  assert.equal(seen.probe.length, 0);
});

test('a busy bridge (429/503) is retried', async () => {
  const seen = stub({
    clip: (n) => (n < 3 ? { status: n === 1 ? 429 : 503, body: null } : { status: 200, body: { data: [] } }),
  });
  await bridge.setGroupedLight('g1', { on: { on: true } });
  assert.equal(seen.clip.length, 3);
});

test('a bridge error is reported with its description', async () => {
  stub({ clip: () => ({ status: 400, body: { errors: [{ description: 'invalid value' }] } }) });
  await assert.rejects(bridge.setLight('l1', { on: { on: true } }), /invalid value/);
});

test('a rejected key is UNAUTHORIZED once the address is confirmed to be our bridge', async () => {
  stub({ clip: () => ({ status: 403, body: null }), probe: () => ({ bridgeid: 'abc' }) });
  await assert.rejects(bridge.getRooms(), (e) => e.code === 'UNAUTHORIZED');
});

test('an unreachable bridge fails as UNREACHABLE', { timeout: 20000 }, async () => {
  stub({
    clip: () => {
      throw Object.assign(new Error('connect EHOSTUNREACH'), { code: 'EHOSTUNREACH' });
    },
  });
  await assert.rejects(bridge.getRooms(), (e) => e.code === 'UNREACHABLE');
});

test('a v1 POST that timed out is not sent again', async () => {
  let calls = 0;
  client.v1 = async () => {
    calls++;
    throw new Error('Timeout mot bryggan');
  };
  await assert.rejects(bridge.apiV1('POST', '/rules', {}), (e) => e.code === 'UNREACHABLE');
  assert.equal(calls, 1);
});

test('devices without contact are reported as unreachable', async () => {
  client.clip = async () => ({
    status: 200,
    body: { data: [
      { owner: { rid: 'dev-a' }, status: 'connected' },
      { owner: { rid: 'dev-b' }, status: 'connectivity_issue' },
    ] },
  });
  assert.deepEqual([...(await bridge.unreachableDevices())], ['dev-b']);
});

test('rooms count their lamps and the ones out of contact, ignoring switches', async () => {
  const data = {
    '/device': [
      { id: 'dev-a', services: [{ rtype: 'light' }] },
      { id: 'dev-b', services: [{ rtype: 'light' }] },
      { id: 'dev-switch', services: [{ rtype: 'button' }] },
    ],
    '/zigbee_connectivity': [
      { owner: { rid: 'dev-a' }, status: 'connected' },
      { owner: { rid: 'dev-b' }, status: 'connectivity_issue' },
      { owner: { rid: 'dev-switch' }, status: 'connectivity_issue' },
    ],
    // The bridge still claims that the lost lamp is lit.
    '/light': [
      { owner: { rid: 'dev-a' }, on: { on: true } },
      { owner: { rid: 'dev-b' }, on: { on: true } },
    ],
  };
  client.clip = async (ip, key, path) => ({ status: 200, body: { data: data[path] } });
  const rooms = [{ id: 'r1', children: ['dev-a', 'dev-b', 'dev-switch'].map((rid) => ({ rid, rtype: 'device' })) }];
  assert.deepEqual((await bridge.roomReach(rooms)).get('r1'), { lights: 2, unreachable: 1, lit: 1 });
});
