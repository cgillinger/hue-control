const db = require('./db');

// The order in which a user wants to see things: their rooms, or the lamps in
// one room. `scope` is 'rooms' or a room id.
const MAX_IDS = 200;

function save(userId, scope, ids) {
  db.prepare(`INSERT INTO view_order (user_id, scope, ids) VALUES (?, ?, ?)
    ON CONFLICT(user_id, scope) DO UPDATE SET ids = excluded.ids`).run(userId, scope, JSON.stringify(ids));
}

const valid = (ids) => Array.isArray(ids) && ids.length <= MAX_IDS
  && ids.every((id) => typeof id === 'string' && id.length <= 64);

// What the user has placed comes first; anything new since then comes last.
function sort(userId, scope, items) {
  const row = db.prepare('SELECT ids FROM view_order WHERE user_id = ? AND scope = ?').get(userId, scope);
  if (!row) return items;
  const place = new Map(JSON.parse(row.ids).map((id, i) => [id, i]));
  const at = (item) => place.get(item.id) ?? Infinity;
  return [...items].sort((a, b) => (at(a) === at(b) ? 0 : at(a) - at(b)));
}

module.exports = { save, valid, sort };
