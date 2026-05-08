const express = require('express');
const jwt = require('jsonwebtoken');
const db = require('../db');
const { authenticate } = require('../middleware/auth');

const router = express.Router();

const COOKIE_OPTIONS = {
  httpOnly: true,
  sameSite: 'strict',
  maxAge: 7 * 24 * 60 * 60 * 1000,
};

router.post('/login', (req, res) => {
  const { name, pin } = req.body;
  if (!name || !pin) {
    return res.status(400).json({ error: 'Namn och PIN krävs' });
  }

  const user = db.prepare('SELECT id, name, pin, role FROM users WHERE name = ?').get(name);
  if (!user || user.pin !== pin) {
    return res.status(401).json({ error: 'Fel namn eller PIN' });
  }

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
