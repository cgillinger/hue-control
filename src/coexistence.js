const db = require('./db');
const bridge = require('./hue/bridge');

// Coexistence with the bridge's own routines. We never delete another app's
// routine — we only pause it (enabled:false) and record the pause so we can
// explain it and restore it. enabled lives on the bridge, so every app
// (including the Hue app) sees the change; this table just remembers *why*.

const name = (b) => (b.metadata?.name || b.behavior_name || '(namnlös)').trim();

function recordOverride(behavior, roomId, scheduleId) {
  const active = db
    .prepare('SELECT id FROM bridge_overrides WHERE behavior_id = ? AND restored_at IS NULL')
    .get(behavior.id);
  if (active) {
    db.prepare('UPDATE bridge_overrides SET room_id = ?, schedule_id = ? WHERE id = ?').run(
      roomId,
      scheduleId,
      active.id
    );
  } else {
    db.prepare(
      'INSERT INTO bridge_overrides (behavior_id, behavior_name, room_id, schedule_id) VALUES (?, ?, ?, ?)'
    ).run(behavior.id, name(behavior), roomId, scheduleId);
  }
}

// Surface active bridge routines for a room, and — if disable is set — pause
// them, recording each. Best-effort: a bridge failure yields no conflicts and
// never blocks schedule CRUD.
async function check(roomId, scheduleId, { disable } = {}) {
  let active;
  try {
    // Only time-based routines collide with a schedule; skip switches/sensors.
    active = (await bridge.behaviorsForRoom(roomId)).filter(
      (b) => b.enabled && !bridge.isDeviceTriggered(b)
    );
  } catch {
    return { conflicts: [], disabled: [] };
  }
  const conflicts = active.map((b) => ({ id: b.id, name: name(b) }));
  const disabled = [];
  if (disable) {
    for (const b of active) {
      try {
        await bridge.setBehaviorEnabled(b.id, false);
        recordOverride(b, roomId, scheduleId);
        disabled.push({ id: b.id, name: name(b) });
      } catch {
        /* leave it enabled if the toggle failed */
      }
    }
  }
  return { conflicts, disabled };
}

// Restore everything a schedule paused — unless another active schedule still
// targets the same room, in which case ownership is handed over and it stays
// paused.
async function restoreForSchedule(scheduleId) {
  const rows = db
    .prepare('SELECT * FROM bridge_overrides WHERE schedule_id = ? AND restored_at IS NULL')
    .all(scheduleId);
  const restored = [];
  for (const o of rows) {
    const other = db
      .prepare('SELECT id FROM schedules WHERE hue_room_id = ? AND enabled = 1 AND id != ?')
      .get(o.room_id, scheduleId);
    if (other) {
      db.prepare('UPDATE bridge_overrides SET schedule_id = ? WHERE id = ?').run(other.id, o.id);
      continue;
    }
    try {
      await bridge.setBehaviorEnabled(o.behavior_id, true);
      db.prepare("UPDATE bridge_overrides SET restored_at = datetime('now') WHERE id = ?").run(o.id);
      restored.push({ id: o.behavior_id, name: o.behavior_name });
    } catch {
      /* bridge unreachable — stays recorded as active, retried on next teardown */
    }
  }
  return restored;
}

function listActive() {
  return db
    .prepare(
      `SELECT behavior_id AS id, behavior_name AS name, room_id AS roomId,
              schedule_id AS scheduleId, disabled_at AS disabledAt
       FROM bridge_overrides WHERE restored_at IS NULL ORDER BY disabled_at DESC`
    )
    .all();
}

// Admin one-click restore of a single paused routine.
async function restoreBehavior(behaviorId) {
  await bridge.setBehaviorEnabled(behaviorId, true);
  db.prepare(
    "UPDATE bridge_overrides SET restored_at = datetime('now') WHERE behavior_id = ? AND restored_at IS NULL"
  ).run(behaviorId);
}

module.exports = { check, restoreForSchedule, listActive, restoreBehavior };
