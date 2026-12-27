const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const dir = require('./helpers').useTempDb();

// End-to-end over HTTP against a real server process with an empty database
// (no bridge paired).
const PORT = 3900 + Math.floor(Math.random() * 90);
const base = `http://127.0.0.1:${PORT}`;
let child;
let cookie = '';

async function call(method, url, body, { auth = true } = {}) {
  const res = await fetch(base + url, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(auth && cookie ? { Cookie: cookie } : {}) },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* not json */
  }
  return { status: res.status, json, headers: res.headers };
}

async function login(name, pin) {
  const res = await call('POST', '/api/auth/login', { name, pin }, { auth: false });
  const set = res.headers.get('set-cookie');
  return { ...res, cookie: set ? set.split(';')[0] : '' };
}

test.before(async () => {
  child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), DB_PATH: path.join(dir, 'http.db') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise((resolve, reject) => {
    child.stdout.on('data', (d) => String(d).includes('listening') && resolve());
    child.on('exit', (code) => reject(new Error(`server exited early (${code})`)));
  });
  cookie = (await login('admin', '0000')).cookie;
  assert.ok(cookie);
});

test.after(() => child.kill());

test('healthz answers without a session', async () => {
  assert.equal((await call('GET', '/healthz', undefined, { auth: false })).status, 200);
});

test('no CORS headers are sent', async () => {
  const res = await fetch(base + '/api/auth/login', {
    method: 'OPTIONS',
    headers: { Origin: 'http://evil.example', 'Access-Control-Request-Method': 'POST' },
  });
  assert.equal(res.headers.get('access-control-allow-origin'), null);
});

test('bad input is refused and the server stays up', async () => {
  const bad = [
    { name: {}, roomId: 'r', time: '07:00', days: [1] },
    { name: 'x', roomId: { a: 1 }, time: '07:00', days: [1] },
    { name: 'x', roomId: 'r', time: 700, days: [1] },
    { name: 'x', roomId: 'r', time: '07:00', days: [1], userId: 99999 },
  ];
  for (const body of bad) assert.equal((await call('POST', '/api/schedules', body)).status, 400);
  assert.equal((await call('POST', '/api/schedules', '{not json')).status, 400);
  assert.equal((await call('PUT', '/api/hue/rooms/r1', {})).status, 400);
  assert.equal((await call('GET', '/api/nope')).status, 404);
  assert.equal((await call('GET', '/api/auth/me')).status, 200);
});

test('schedule CRUD works without a bridge', async () => {
  const made = await call('POST', '/api/schedules', {
    name: ' Morgon ', roomId: 'room-1', time: '06:45', days: [1, 2, 3], action: { brightness: 90, durationMs: 600000 },
  });
  assert.equal(made.status, 201);
  assert.equal(made.json.name, 'Morgon');
  const id = made.json.id;
  assert.equal((await call('PUT', `/api/schedules/${id}`, { time: '25:00' })).status, 400);
  assert.equal((await call('PUT', `/api/schedules/${id}`, { enabled: false })).json.enabled, false);
  assert.equal((await call('DELETE', `/api/schedules/${id}`)).status, 200);
});

test('a removed user loses access at once', async () => {
  const made = await call('POST', '/api/users', { name: 'Tmp', pin: '1234', role: 'child' });
  assert.equal(made.status, 201);
  const session = await login('Tmp', '1234');
  const asTmp = (url) => fetch(base + url, { headers: { Cookie: session.cookie } });
  assert.equal((await asTmp('/api/auth/me')).status, 200);
  assert.equal((await call('DELETE', `/api/users/${made.json.id}`)).status, 200);
  assert.equal((await asTmp('/api/auth/me')).status, 401);
});

test('repeated wrong PINs lock the account, even for the right PIN', async () => {
  await call('POST', '/api/users', { name: 'Locked', pin: '4321', role: 'child' });
  let last;
  for (let i = 0; i < 10; i++) last = await login('Locked', '0001');
  assert.equal(last.status, 401);
  assert.equal((await login('Locked', '0002')).status, 429);
  assert.equal((await login('Locked', '4321')).status, 429);
  assert.equal((await login('admin', '0000')).status, 200); // others are unaffected
});

test('lamps are managed by admins only', async () => {
  assert.equal((await call('GET', '/api/lamps', undefined, { auth: false })).status, 401);
  await call('POST', '/api/users', { name: 'Kid', pin: '1234', role: 'child' });
  const kid = (await login('Kid', '1234')).cookie;
  for (const [method, url] of [['GET', '/api/lamps'], ['POST', '/api/lamps'], ['DELETE', '/api/lamps/x']]) {
    assert.equal((await fetch(base + url, { method, headers: { Cookie: kid } })).status, 403);
  }
  assert.equal((await call('POST', '/api/lamps', { serial: 'nope', name: 'x' })).status, 400);
  assert.equal((await call('GET', '/api/lamps')).status, 409); // no bridge paired
});
