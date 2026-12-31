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

  -- A schedule belongs to a user (the owner); only the owner or an admin may
  -- edit it. days is a CSV of ISO weekdays (1=Mon..7=Sun); action is JSON in the
  -- simple control vocabulary (on/brightness/mirek/color/effect/durationMs).
  CREATE TABLE IF NOT EXISTS schedules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    hue_room_id TEXT NOT NULL,
    time TEXT NOT NULL,
    days TEXT NOT NULL,
    action TEXT NOT NULL DEFAULT '{}',
    enabled INTEGER NOT NULL DEFAULT 1,
    last_fired TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  -- Audit of bridge routines we have paused on a user's behalf, so we can show
  -- why a routine is off and restore it later. A row is "active" while
  -- restored_at IS NULL. schedule_id is the schedule that owns the pause (it may
  -- dangle after the schedule is gone — we keep the row for history).
  CREATE TABLE IF NOT EXISTS bridge_overrides (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    behavior_id TEXT NOT NULL,
    behavior_name TEXT,
    room_id TEXT,
    schedule_id INTEGER,
    disabled_at TEXT DEFAULT (datetime('now')),
    restored_at TEXT
  );

  -- A switch's rules and resourcelink (JSON) as they were before we wrote to
  -- them, for undo. Never pruned.
  CREATE TABLE IF NOT EXISTS switch_snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id TEXT NOT NULL,
    device_name TEXT,
    data TEXT NOT NULL,
    reason TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  );

  -- Lost contact with lamps, see contactLog.js. Times are epoch milliseconds.
  CREATE TABLE IF NOT EXISTS lamp_outages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id TEXT NOT NULL,
    last_seen INTEGER,
    lost_at INTEGER NOT NULL,
    back_at INTEGER,
    rolled_to INTEGER
  );
  CREATE TABLE IF NOT EXISTS lamp_days (
    device_id TEXT NOT NULL,
    day TEXT NOT NULL,
    minutes INTEGER NOT NULL,
    PRIMARY KEY (device_id, day)
  );
  CREATE TABLE IF NOT EXISTS lamp_check (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    at INTEGER NOT NULL
  );

  -- Single lamps handed to a user, see tiles.js. light_ids is a JSON list.
  CREATE TABLE IF NOT EXISTS user_tiles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    light_ids TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  -- See order.js. ids is a JSON list.
  CREATE TABLE IF NOT EXISTS view_order (
    user_id INTEGER NOT NULL,
    scope TEXT NOT NULL,
    ids TEXT NOT NULL,
    PRIMARY KEY (user_id, scope),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );
`);

// Columns added since the first version; CREATE TABLE leaves an old table as it is.
if (!db.pragma('table_info(users)').some((c) => c.name === 'dimmers')) {
  // 1: a large brightness slider on every lamp in the home view.
  db.exec('ALTER TABLE users ADD COLUMN dimmers INTEGER NOT NULL DEFAULT 0');
}

const existingAdmin = db.prepare("SELECT id FROM users WHERE role = 'admin' LIMIT 1").get();
if (!existingAdmin) {
  db.prepare("INSERT INTO users (name, pin, role) VALUES (?, ?, 'admin')").run('admin', '0000');
  console.log('Default admin created, PIN: 0000');
}

module.exports = db;
