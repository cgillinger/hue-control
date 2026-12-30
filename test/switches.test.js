const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const dir = require('./helpers').useTempDb();
const { createMock, BRIDGE_ID, APP_KEY } = require('./mockBridge');
const tap = require('../src/hue/tap');

const PORT = 4300 + Math.floor(Math.random() * 90); // not 4045: fetch refuses it
const base = `http://127.0.0.1:${PORT}`;
const mock = createMock();
const seen = [];
let child;
let admin;
let kid;

async function call(method, url, body, cookie = admin) {
  const res = await fetch(base + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(cookie && { Cookie: cookie }) },
    body: body && JSON.stringify(body),
  });
  const text = await res.text();
  seen.push(text);
  return { status: res.status, json: JSON.parse(text), cookie: res.headers.get('set-cookie')?.split(';')[0] };
}

test.before(async () => {
  const bridgePort = await mock.start();
  require('../src/db')
    .prepare('INSERT INTO bridge (id, bridgeid, ip, app_key) VALUES (1, ?, ?, ?)')
    .run(BRIDGE_ID, '127.0.0.1', APP_KEY);
  child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), HUE_BRIDGE_PORT: String(bridgePort), DB_PATH: path.join(dir, 'test.db') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', (d) => seen.push(String(d)));
  await new Promise((resolve, reject) => {
    child.stdout.on('data', (d) => {
      seen.push(String(d));
      if (String(d).includes('listening')) resolve();
    });
    child.on('exit', (code) => reject(new Error(`server exited early (${code})`)));
  });
  admin = (await call('POST', '/api/auth/login', { name: 'admin', pin: '0000' }, '')).cookie;
  await call('POST', '/api/users', { name: 'Barn', pin: '1234', role: 'child' });
  kid = (await call('POST', '/api/auth/login', { name: 'Barn', pin: '1234' }, '')).cookie;
});

test.after(() => {
  child.kill();
  mock.stop();
});

test.beforeEach(() => {
  mock.reset();
  require('../src/db').prepare('DELETE FROM switch_snapshots').run();
});

const get = async (id = 'dev-tap-a') => (await call('GET', '/api/switches')).json.switches.find((s) => s.id === id);
const actions = (s) => s.buttons.map((b) => b.action);
const save = async (n, action, { id = 'dev-tap-a', ...extra } = {}) =>
  call('PUT', `/api/switches/${id}/buttons/${n}`, { revision: (await get(id)).revision, action, ...extra });
const restore = async (id = 'dev-tap-a') =>
  call('POST', `/api/switches/${id}/restore`, { revision: (await get(id)).revision });

// Every rule of the sensor must be in its link, or the bridge may collect it.
function assertLinked(sensor, linkId) {
  const { rules, resourcelinks } = mock.data.v1;
  const own = Object.keys(rules).filter((id) => tap.isTiedTo(rules[id], sensor)).map((id) => `/rules/${id}`);
  const linked = resourcelinks[linkId].links.filter((l) => l.startsWith('/rules/'));
  assert.deepEqual(linked.sort(), own.sort());
}

test('lists the taps with parsed buttons, groups and scenes', async () => {
  const { json } = await call('GET', '/api/switches');
  const [a, b, c] = json.switches;
  assert.deepEqual(actions(a), [
    { type: 'toggle', groupId: '1' },
    { type: 'scene', groupId: '1', sceneId: 'sc-cosy' },
    { type: 'scene', groupId: '1', sceneId: 'sc-one' },
    { type: 'toggle', groupId: '2', sceneId: 'sc-film' },
  ]);
  assert.deepEqual(actions(b).map((x) => x.type), ['on', 'on', 'on', 'toggle']);
  assert.deepEqual(actions(c).map((x) => x.type), ['toggle', 'custom', 'off', 'none']);
  assert.equal(a.buttons[0].label, 'Köket av/på');
  assert.deepEqual(json.groups.map((g) => g.id), ['0', '1', '2', '3']);
  assert.deepEqual(json.groups[0].scenes, []);
  assert.deepEqual(json.groups[1].scenes.map((s) => [s.id, s.lights.length]), [['sc-cosy', 3], ['sc-one', 1]]);
});

test('only exact rule shapes are understood', () => {
  const on = tap.buildRules('5', 1, { type: 'on', groupId: '1' }).map((r) => ({ id: '1', ...r }));
  const type = (change) => {
    const rules = structuredClone(on);
    change(rules[0]);
    return tap.parseButton(rules, '5', 1).type;
  };
  assert.equal(type(() => {}), 'on');
  assert.equal(type((r) => (r.status = 'disabled')), 'custom');
  assert.equal(type((r) => (r.actions[0].body.bri = 10)), 'custom');
  assert.equal(type((r) => r.conditions.push({ address: '/config/localtime', operator: 'in', value: 'x' })), 'custom');
  assert.equal(tap.revision(on, []), tap.revision([{ ...on[0], timestriggered: 9 }], []));
});

test('a toggle with a scene works on any button', async () => {
  for (const n of [1, 2, 3, 4]) {
    const res = await save(n, { type: 'toggle', groupId: '1', sceneId: 'sc-cosy' });
    assert.equal(res.status, 200, res.json.error);
    assert.deepEqual(actions(res.json.switches[0])[n - 1], { type: 'toggle', groupId: '1', sceneId: 'sc-cosy' });
    assertLinked('10', '1');
  }
});

test('toggle to scene deletes last, after the link; scene to toggle links the new rule', async () => {
  assert.equal((await save(1, { type: 'scene', groupId: '1', sceneId: 'sc-cosy' })).status, 200);
  assert.deepEqual(mock.writes.map((w) => `${w.method} ${w.resource}`),
    ['PUT rules', 'PUT resourcelinks', 'DELETE rules']);
  assert.deepEqual(Object.keys(mock.writes[0].body).sort(), ['actions', 'conditions', 'name']);
  assertLinked('10', '1');

  mock.writes.length = 0;
  assert.equal((await save(2, { type: 'toggle', groupId: '1' })).status, 200);
  assert.deepEqual(mock.writes.map((w) => `${w.method} ${w.resource}`),
    ['PUT rules', 'POST rules', 'PUT resourcelinks']);
  assertLinked('10', '1');
});

test('a switch without a link gets one', async () => {
  delete mock.data.v1.resourcelinks['1'];
  assert.equal((await save(1, { type: 'off', groupId: '1' })).status, 200);
  assertLinked('10', Object.keys(mock.data.v1.resourcelinks).at(-1));
});

test('stale revision, foreign automation and custom buttons are refused', async () => {
  const stale = await call('PUT', '/api/switches/dev-tap-a/buttons/1', { revision: 'old', action: { type: 'none' } });
  assert.deepEqual([stale.status, stale.json.code], [409, 'CHANGED']);

  const custom = await save(2, { type: 'off', groupId: '2' }, { id: 'dev-tap-c' });
  assert.deepEqual([custom.status, custom.json.code], [409, 'CUSTOM']);
  assert.equal(mock.writes.length, 0);
  assert.equal((await save(2, { type: 'off', groupId: '2' }, { id: 'dev-tap-c', replaceCustom: true })).status, 200);
  assertLinked('12', '3');

  mock.data.v2.behavior_instance.push({ id: 'b1', configuration: { device: { rid: 'dev-tap-a', rtype: 'device' } } });
  const managed = await save(1, { type: 'none' });
  assert.deepEqual([managed.status, managed.json.code], [409, 'MANAGED_ELSEWHERE']);
  assert.equal((await get()).managedElsewhere, true);
});

test('bad input is 400, unknown ids are 404', async () => {
  assert.equal((await save(1, { type: 'on', groupId: '99' })).status, 400);
  assert.equal((await save(1, { type: 'scene', groupId: '2', sceneId: 'sc-cosy' })).status, 400);
  assert.equal((await save(1, { type: 'dance' })).status, 400);
  assert.equal((await save(5, { type: 'none' })).status, 404);
  assert.equal((await call('PUT', '/api/switches/nope/name', { name: 'x' })).status, 404);
  assert.equal(mock.writes.length, 0);
});

const STEPS = [
  ['PUT on a rule', 1, { type: 'scene', groupId: '1', sceneId: 'sc-cosy' }, 'PUT', /rules\//],
  ['POST of a rule', 2, { type: 'toggle', groupId: '2' }, 'POST', /rules$/],
  ['PUT on the link', 2, { type: 'toggle', groupId: '2' }, 'PUT', /resourcelinks/],
  ['DELETE of a rule', 1, { type: 'on', groupId: '1' }, 'DELETE', /rules/],
];
for (const [name, n, action, method, pattern] of STEPS) {
  for (const applied of [false, true]) {
    test(`a failed ${name} (${applied ? 'after' : 'before'} taking effect) is rolled back`, async () => {
      const before = actions(await get());
      mock.failNext(method, pattern, { apply: applied });
      const res = await save(n, action);
      assert.equal(res.status, 500);
      assert.equal(res.json.rolledBack, true);
      assert.deepEqual(actions(await get()), before);
      assert.equal((await get()).canRestore, false);
      assertLinked('10', '1');
    });
  }
}

test('a failed POST of a missing link is rolled back', async () => {
  delete mock.data.v1.resourcelinks['1'];
  const before = actions(await get());
  mock.failNext('POST', /resourcelinks/);
  const res = await save(1, { type: 'off', groupId: '1' });
  assert.equal(res.json.rolledBack, true);
  assert.deepEqual(actions(await get()), before);
});

test('a failed rollback is reported as such', async () => {
  mock.failNext('PUT', /resourcelinks/);
  mock.failNext('DELETE', /rules/);
  const res = await save(2, { type: 'toggle', groupId: '2' });
  assert.equal(res.json.rolledBack, false);
});

test('restore recreates a deleted rule, and the restore can be undone', async () => {
  const before = actions(await get());
  await save(1, { type: 'off', groupId: '1' });
  const changed = actions(await get());
  assert.equal((await restore()).status, 200);
  assert.deepEqual(actions(await get()), before);
  assertLinked('10', '1');
  assert.equal((await restore()).status, 200);
  assert.deepEqual(actions(await get()), changed);
  assertLinked('10', '1');
});

test('rename trims and validates', async () => {
  const res = await call('PUT', '/api/switches/dev-tap-a/name', { name: '  Ytterdörren ' });
  assert.equal(res.json.switches[0].name, 'Ytterdörren');
  for (const name of ['', '   ', 'x'.repeat(33), 5]) {
    assert.equal((await call('PUT', '/api/switches/dev-tap-a/name', { name })).status, 400);
  }
});

test('a child user is refused', async () => {
  assert.equal((await call('GET', '/api/switches', undefined, kid)).status, 403);
  assert.equal((await call('PUT', '/api/switches/dev-tap-a/name', { name: 'x' }, kid)).status, 403);
  assert.equal((await call('POST', '/api/switches/dev-tap-a/restore', {}, kid)).status, 403);
});

test('the app key never appears in responses or logs when v1 fails', async () => {
  mock.failNext('GET', /rules/);
  assert.equal((await call('GET', '/api/switches')).status, 500);
  mock.failNext('PUT', /resourcelinks/);
  mock.failNext('DELETE', /rules/);
  await save(2, { type: 'toggle', groupId: '2' });
  const all = seen.join('\n');
  assert.ok(all.includes('***'), 'the mock did quote the key');
  assert.ok(!all.includes(APP_KEY));
});
