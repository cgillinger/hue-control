const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

const dbPath = process.env.DB_PATH || './data/hue-control.db';
const dbDir = path.dirname(path.resolve(dbPath));

if (!fs.existsSync(dbDir)) {
  fs.mkdirSync(dbDir, { recursive: true });
}

const db = new Database(dbPath);

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    pin TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'child' CHECK(role IN ('admin', 'child')),
    created_at TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS user_rooms (
    user_id INTEGER NOT NULL,
    hue_room_id TEXT NOT NULL,
    PRIMARY KEY (user_id, hue_room_id),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  -- Single paired Hue bridge (id is pinned to 1). bridgeid is stable across IP
  -- changes; ip is refreshed automatically via re-discovery when it moves.
  CREATE TABLE IF NOT EXISTS bridge (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    bridgeid TEXT NOT NULL,
    ip TEXT NOT NULL,
    app_key TEXT,
    client_key TEXT,
    last_seen TEXT
  );
`);

const existingAdmin = db.prepare("SELECT id FROM users WHERE role = 'admin' LIMIT 1").get();
if (!existingAdmin) {
  db.prepare("INSERT INTO users (name, pin, role) VALUES (?, ?, 'admin')").run('admin', '0000');
  console.log('Default admin created, PIN: 0000');
}

module.exports = db;
