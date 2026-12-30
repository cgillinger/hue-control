const test = require('node:test');
const assert = require('node:assert/strict');
require('./helpers').useTempDb();

const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const db = require('../src/db');
const authRoutes = require('../src/routes/auth');

const DAY = 24 * 60 * 60;
let server;
let base;

test.before(async () => {
  const app = express();
  app.use(cookieParser(), express.json());
  app.use('/api/auth', authRoutes);
  await new Promise((resolve) => (server = app.listen(0, '127.0.0.1', resolve)));
  base = `http://127.0.0.1:${server.address().port}/api/auth`;
});
test.after(() => server.close());

function user(name, role) {
  const { lastInsertRowid } = db.prepare('INSERT INTO users (name, pin, role) VALUES (?, ?, ?)').run(name, '1234', role);
  return { id: Number(lastInsertRowid), name, role };
}

async function me(account, ageSeconds) {
  const iat = Math.floor(Date.now() / 1000) - ageSeconds;
  const token = jwt.sign({ ...account, iat }, process.env.JWT_SECRET, { expiresIn: '7d' });
  const res = await fetch(`${base}/me`, { headers: { Cookie: `hue_token=${token}` } });
  assert.equal(res.status, 200);
  return res.headers.get('set-cookie');
}

const maxAge = (cookie) => Number(/Max-Age=(\d+)/.exec(cookie)[1]);

async function login(name) {
  const res = await fetch(`${base}/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, pin: '1234' }),
  });
  return res.headers.get('set-cookie');
}

test('a child signs in for 400 days, an admin for 7, without Secure', async () => {
  user('kid-login', 'child');
  user('boss-login', 'admin');
  const kid = await login('kid-login');
  const boss = await login('boss-login');
  assert.equal(maxAge(kid), 400 * DAY);
  assert.equal(maxAge(boss), 7 * DAY);
  assert.doesNotMatch(kid + boss, /Secure/i);
});

test('an old child session is renewed, a fresh one is not', async () => {
  const kid = user('kid', 'child');
  const renewed = await me(kid, 2 * DAY);
  assert.equal(maxAge(renewed), 400 * DAY);
  const claims = jwt.verify(/hue_token=([^;]+)/.exec(renewed)[1], process.env.JWT_SECRET);
  assert.equal(claims.exp - claims.iat, 400 * DAY);
  assert.equal(await me(kid, 60), null);
});

test('an admin session is never renewed, whatever the token claims', async () => {
  const boss = user('boss', 'admin');
  assert.equal(await me(boss, 2 * DAY), null);
  assert.equal(await me({ ...boss, role: 'child' }, 2 * DAY), null);
});
