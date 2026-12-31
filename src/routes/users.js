const express = require('express');
const db = require('../db');
const { authenticate, requireAdmin } = require('../middleware/auth');
const coexistence = require('../coexistence');
const { wrap } = require('../async');
const tiles = require('../tiles');

const router = express.Router();

const PIN_RE = /^\d{4,8}$/;
const ROLES = new Set(['admin', 'child']);
const TILES_HELP = 'Varje egen lampa måste ha ett namn och minst en vald lampa';

// All user management is admin-only.
router.use(authenticate, requireAdmin);

function adminCount(excludeId) {
  const sql = "SELECT COUNT(*) AS n FROM users WHERE role = 'admin'" + (excludeId ? ' AND id != ?' : '');
  return db.prepare(sql).get(...(excludeId ? [excludeId] : [])).n;
}

function userJson(u) {
  const rooms = db
    .prepare('SELECT hue_room_id FROM user_rooms WHERE user_id = ?')
    .all(u.id)
    .map((r) => r.hue_room_id);
  return { id: u.id, name: u.name, role: u.role, createdAt: u.created_at, dimmers: !!u.dimmers, rooms, tiles: tiles.list(u.id) };
}

// Replace a user's full room assignment list in one transaction.
const setRooms = db.transaction((userId, rooms) => {
  db.prepare('DELETE FROM user_rooms WHERE user_id = ?').run(userId);
  const ins = db.prepare('INSERT OR IGNORE INTO user_rooms (user_id, hue_room_id) VALUES (?, ?)');
  for (const rid of rooms) if (typeof rid === 'string' && rid.trim()) ins.run(userId, rid);
});

const badDimmers = (v) => v !== undefined && typeof v !== 'boolean';
const DIMMERS_HELP = 'dimmers måste vara true eller false';

const getUser = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(id);

router.get('/', (req, res) => {
  const users = db.prepare('SELECT id, name, role, dimmers, created_at FROM users ORDER BY role, name').all();
  res.json(users.map(userJson));
});

router.post('/', (req, res) => {
  const { name, pin, role = 'child' } = req.body || {};
  if (typeof name !== 'string' || !name.trim()) return res.status(400).json({ error: 'name krävs' });
  if (typeof pin !== 'string' || !PIN_RE.test(pin)) {
    return res.status(400).json({ error: 'pin måste vara 4–8 siffror' });
  }
  if (!ROLES.has(role)) return res.status(400).json({ error: 'role måste vara admin eller child' });
  if (db.prepare('SELECT 1 FROM users WHERE name = ?').get(String(name).trim())) {
    return res.status(409).json({ error: 'Namnet är upptaget' });
  }
  if (req.body.tiles !== undefined && !tiles.valid(req.body.tiles)) {
    return res.status(400).json({ error: TILES_HELP });
  }
  if (badDimmers(req.body.dimmers)) return res.status(400).json({ error: DIMMERS_HELP });
  const info = db
    .prepare('INSERT INTO users (name, pin, role, dimmers) VALUES (?, ?, ?, ?)')
    .run(String(name).trim(), pin, role, Number(req.body.dimmers ?? false));
  if (Array.isArray(req.body.rooms)) setRooms(info.lastInsertRowid, req.body.rooms);
  if (req.body.tiles) tiles.save(info.lastInsertRowid, req.body.tiles);
  res.status(201).json(userJson(getUser(info.lastInsertRowid)));
});

router.put('/:id', (req, res) => {
  const u = getUser(req.params.id);
  if (!u) return res.status(404).json({ error: 'Användaren finns inte' });

  const rawName = req.body.name ?? u.name;
  const name = typeof rawName === 'string' ? rawName.trim() : '';
  const role = req.body.role ?? u.role;
  if (!name) return res.status(400).json({ error: 'name krävs' });
  if (!ROLES.has(role)) return res.status(400).json({ error: 'role måste vara admin eller child' });
  if (req.body.pin !== undefined && (typeof req.body.pin !== 'string' || !PIN_RE.test(req.body.pin))) {
    return res.status(400).json({ error: 'pin måste vara 4–8 siffror' });
  }
  if (name !== u.name && db.prepare('SELECT 1 FROM users WHERE name = ? AND id != ?').get(name, u.id)) {
    return res.status(409).json({ error: 'Namnet är upptaget' });
  }
  // Never leave the system without an admin.
  if (u.role === 'admin' && role !== 'admin' && adminCount(u.id) === 0) {
    return res.status(409).json({ error: 'Kan inte ta bort den sista administratören' });
  }
  if (req.body.tiles !== undefined && !tiles.valid(req.body.tiles)) {
    return res.status(400).json({ error: TILES_HELP });
  }
  if (badDimmers(req.body.dimmers)) return res.status(400).json({ error: DIMMERS_HELP });
  const dimmers = Number(req.body.dimmers ?? u.dimmers);
  const pin = req.body.pin !== undefined ? req.body.pin : u.pin;
  db.prepare('UPDATE users SET name = ?, pin = ?, role = ?, dimmers = ? WHERE id = ?').run(name, pin, role, dimmers, u.id);
  if (Array.isArray(req.body.rooms)) setRooms(u.id, req.body.rooms);
  if (req.body.tiles) tiles.save(u.id, req.body.tiles);
  res.json(userJson(getUser(u.id)));
});

router.delete('/:id', wrap(async (req, res) => {
  const u = getUser(req.params.id);
  if (!u) return res.status(404).json({ error: 'Användaren finns inte' });
  if (u.id === req.user.id) return res.status(409).json({ error: 'Du kan inte ta bort dig själv' });
  if (u.role === 'admin' && adminCount(u.id) === 0) {
    return res.status(409).json({ error: 'Kan inte ta bort den sista administratören' });
  }
  // The user's schedules go with them (FK cascade), so first hand back any
  // bridge routines those schedules had paused.
  const owned = db.prepare('SELECT id FROM schedules WHERE user_id = ?').all(u.id);
  for (const { id } of owned) await coexistence.restoreForSchedule(id);
  db.prepare('DELETE FROM users WHERE id = ?').run(u.id);
  res.json({ ok: true });
}));

// Dedicated room-assignment endpoints (alternative to passing rooms on create/update).
router.get('/:id/rooms', (req, res) => {
  const u = getUser(req.params.id);
  if (!u) return res.status(404).json({ error: 'Användaren finns inte' });
  res.json(userJson(u).rooms);
});

router.put('/:id/rooms', (req, res) => {
  const u = getUser(req.params.id);
  if (!u) return res.status(404).json({ error: 'Användaren finns inte' });
  if (!Array.isArray(req.body.rooms)) return res.status(400).json({ error: 'rooms måste vara en lista' });
  setRooms(u.id, req.body.rooms);
  res.json(userJson(getUser(u.id)).rooms);
});

module.exports = router;
