const crypto = require('crypto');
const express = require('express');
const jwt = require('jsonwebtoken');
const db = require('../db');
const { authenticate } = require('../middleware/auth');
const guard = require('../loginGuard');

const router = express.Router();

const COOKIE_OPTIONS = {
  httpOnly: true,
  sameSite: 'strict',
  maxAge: 7 * 24 * 60 * 60 * 1000,
};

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

  const user = db.prepare('SELECT id, name, pin, role FROM users WHERE name = ?').get(name);
  if (!user || !samePin(user.pin, pin)) {
    guard.recordFailure(name, req.ip);
    return res.status(401).json({ error: 'Fel namn eller PIN' });
  }
  guard.recordSuccess(name, req.ip);

  const payload = { id: user.id, name: user.name, role: user.role };
  const token = jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: '7d' });

  res.cookie('hue_token', token, COOKIE_OPTIONS);
  res.json({ id: user.id, name: user.name, role: user.role });
});

router.post('/logout', (req, res) => {
  res.clearCookie('hue_token');
  res.json({ ok: true });
});

router.get('/me', authenticate, (req, res) => {
  res.json({ id: req.user.id, name: req.user.name, role: req.user.role });
});

module.exports = router;
