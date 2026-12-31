const crypto = require('crypto');
const express = require('express');
const jwt = require('jsonwebtoken');
const db = require('../db');
const { authenticate } = require('../middleware/auth');
const guard = require('../loginGuard');

const router = express.Router();

const DAY_S = 24 * 60 * 60;

// How long a sign-in lasts. A child's own phone stays signed in (the session is
// renewed while the app is used); admin sessions are short.
const sessionDays = (role) => (role === 'child' ? 400 : 7);

// No `secure` flag: the app is also served over plain HTTP, and cookies are
// shared between the ports of a host.
function startSession(res, user) {
  const seconds = sessionDays(user.role) * DAY_S;
  const payload = { id: user.id, name: user.name, role: user.role };
  const token = jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: seconds });
  res.cookie('hue_token', token, { httpOnly: true, sameSite: 'strict', maxAge: seconds * 1000 });
}

// What the app is told about the signed-in user.
const userJson = (u) => ({ id: u.id, name: u.name, role: u.role, dimmers: !!u.dimmers });

// Constant-time comparison, so the response time does not leak how much of a
// PIN was right.
function samePin(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

router.post('/login', (req, res) => {
  const { name, pin } = req.body || {};
  if (typeof name !== 'string' || typeof pin !== 'string' || !name || !pin) {
    return res.status(400).json({ error: 'Namn och PIN krävs' });
  }

  const wait = guard.lockedFor(name, req.ip);
  if (wait) {
    const minutes = Math.ceil(wait / 60000);
    return res
      .status(429)
      .json({ error: `För många felaktiga försök. Försök igen om ${minutes} min.`, code: 'LOCKED' });
  }

  const user = db.prepare('SELECT id, name, pin, role, dimmers FROM users WHERE name = ?').get(name);
  if (!user || !samePin(user.pin, pin)) {
    guard.recordFailure(name, req.ip);
    return res.status(401).json({ error: 'Fel namn eller PIN' });
  }
  guard.recordSuccess(name, req.ip);

  startSession(res, user);
  res.json(userJson(user));
});

router.post('/logout', (req, res) => {
  res.clearCookie('hue_token');
  res.json({ ok: true });
});

router.get('/me', authenticate, (req, res) => {
  // `authenticate` has verified the token; only its age is needed here. The role
  // comes from the database, not from the token.
  const { iat } = jwt.decode(req.cookies.hue_token);
  if (req.user.role === 'child' && Date.now() / 1000 - iat > DAY_S) startSession(res, req.user);
  res.json(userJson(req.user));
});

module.exports = router;
