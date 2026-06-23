const express = require('express');
const db = require('../db');
const { authenticate } = require('../middleware/auth');
const { canAccessRoom } = require('../access');
const { sanitizeAction } = require('../hue/state');
const bridge = require('../hue/bridge');
const scheduler = require('../scheduler');

const router = express.Router();
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

// Best-effort coexistence check: surface (and optionally take over) bridge
// routines that touch the same room. Never blocks schedule CRUD — if the bridge
// is unreachable we simply return no conflicts.
async function bridgeCoexistence(roomId, user, disable) {
  try {
    const conflicts = (await bridge.behaviorsForRoom(roomId))
      .filter((b) => b.enabled)
      .map((b) => ({ id: b.id, name: b.metadata?.name || '(namnlös)' }));
    const disabled = [];
    if (disable && user.role === 'admin') {
      for (const c of conflicts) {
        try {
          await bridge.setBehaviorEnabled(c.id, false);
          disabled.push(c);
        } catch {
          /* leave it enabled if the toggle failed */
        }
      }
    }
    return { conflicts, disabled };
  } catch {
    return { conflicts: [], disabled: [] };
  }
}

function attachCoexistence(out, { conflicts, disabled }) {
  if (!conflicts.length) return out;
  out.bridgeConflicts = conflicts;
  const names = conflicts.map((c) => c.name).join(', ');
  out.bridgeConflictMessage = disabled.length
    ? `Inaktiverade krockande brygg-rutiner: ${disabled.map((c) => c.name).join(', ')}.`
    : `Rummet har redan aktiva rutiner på bryggan (${names}) som kan krocka med schemat.`;
  if (disabled.length) out.disabledBridgeBehaviors = disabled;
  return out;
}

function parseDays(input) {
  const arr = (Array.isArray(input) ? input : String(input ?? '').split(','))
    .map(Number)
    .filter((n) => Number.isInteger(n) && n >= 1 && n <= 7);
  return [...new Set(arr)].sort((a, b) => a - b);
}

function rowToJson(r) {
  return {
    id: r.id,
    userId: r.user_id,
    name: r.name,
    roomId: r.hue_room_id,
    time: r.time,
    days: r.days.split(',').map(Number),
    action: JSON.parse(r.action || '{}'),
    enabled: !!r.enabled,
  };
}

// Owner or admin only — this is the "sibling can't touch your routine" guard.
function canEdit(user, row) {
  return user.role === 'admin' || row.user_id === user.id;
}

const getRow = (id) => db.prepare('SELECT * FROM schedules WHERE id = ?').get(id);

// List schedules — children see only their own.
router.get('/', authenticate, (req, res) => {
  const rows =
    req.user.role === 'admin'
      ? db.prepare('SELECT * FROM schedules ORDER BY time').all()
      : db.prepare('SELECT * FROM schedules WHERE user_id = ? ORDER BY time').all(req.user.id);
  res.json(rows.map(rowToJson));
});

router.post('/', authenticate, async (req, res) => {
  const { name, roomId, time } = req.body || {};
  if (!name || !roomId || !TIME_RE.test(time || '')) {
    return res.status(400).json({ error: 'name, roomId och giltig time (HH:MM) krävs' });
  }
  const days = parseDays(req.body.days);
  if (!days.length) {
    return res.status(400).json({ error: 'days måste vara minst en veckodag (1=mån..7=sön)' });
  }
  if (!canAccessRoom(req.user, roomId)) {
    return res.status(403).json({ error: 'Du har inte tillgång till det rummet' });
  }
  // Admin may assign the schedule to another user; otherwise it's yours.
  let ownerId = req.user.id;
  if (req.user.role === 'admin' && Number.isInteger(req.body.userId)) ownerId = req.body.userId;

  const info = db
    .prepare(
      `INSERT INTO schedules (user_id, name, hue_room_id, time, days, action, enabled)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      ownerId,
      name,
      roomId,
      time,
      days.join(','),
      JSON.stringify(sanitizeAction(req.body.action)),
      req.body.enabled === false ? 0 : 1
    );
  const out = rowToJson(getRow(info.lastInsertRowid));
  const coex = await bridgeCoexistence(roomId, req.user, req.body.disableBridgeConflicts === true);
  res.status(201).json(attachCoexistence(out, coex));
});

router.put('/:id', authenticate, async (req, res) => {
  const row = getRow(req.params.id);
  if (!row) return res.status(404).json({ error: 'Schemat finns inte' });
  if (!canEdit(req.user, row)) {
    return res.status(403).json({ error: 'Bara ägaren kan ändra det här schemat' });
  }

  const name = req.body.name ?? row.name;
  const roomId = req.body.roomId ?? row.hue_room_id;
  const time = req.body.time ?? row.time;
  if (!TIME_RE.test(time)) return res.status(400).json({ error: 'Ogiltig time (HH:MM)' });

  const days = req.body.days !== undefined ? parseDays(req.body.days) : row.days.split(',').map(Number);
  if (!days.length) return res.status(400).json({ error: 'days måste vara minst en veckodag' });

  if (roomId !== row.hue_room_id && !canAccessRoom(req.user, roomId)) {
    return res.status(403).json({ error: 'Du har inte tillgång till det rummet' });
  }
  const action =
    req.body.action !== undefined ? JSON.stringify(sanitizeAction(req.body.action)) : row.action;
  const enabled = req.body.enabled !== undefined ? (req.body.enabled ? 1 : 0) : row.enabled;

  db.prepare(
    'UPDATE schedules SET name = ?, hue_room_id = ?, time = ?, days = ?, action = ?, enabled = ? WHERE id = ?'
  ).run(name, roomId, time, days.join(','), action, enabled, row.id);
  const out = rowToJson(getRow(row.id));
  const coex = await bridgeCoexistence(roomId, req.user, req.body.disableBridgeConflicts === true);
  res.json(attachCoexistence(out, coex));
});

router.delete('/:id', authenticate, (req, res) => {
  const row = getRow(req.params.id);
  if (!row) return res.status(404).json({ error: 'Schemat finns inte' });
  if (!canEdit(req.user, row)) {
    return res.status(403).json({ error: 'Bara ägaren kan ta bort det här schemat' });
  }
  db.prepare('DELETE FROM schedules WHERE id = ?').run(row.id);
  res.json({ ok: true });
});

// Test-run a schedule immediately (e.g. preview a sunrise).
router.post('/:id/run', authenticate, async (req, res) => {
  const row = getRow(req.params.id);
  if (!row) return res.status(404).json({ error: 'Schemat finns inte' });
  if (!canEdit(req.user, row)) {
    return res.status(403).json({ error: 'Bara ägaren kan köra det här schemat' });
  }
  try {
    await scheduler.fire(row);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message, code: err.code });
  }
});

module.exports = router;
