const db = require('./db');

// Lamps handed to a user one by one, without the rest of their rooms. A tile is
// one or more lamps under one name (a ceiling light with two bulbs, say) that
// the user sees and controls as a single lamp. The tiles make up a room of their
// own in the API, with the id OWN; a tile's id takes the place of a light id.
const OWN = 'own';
const PREFIX = 'tile-';
const MAX_TILES = 50;
const MAX_LIGHTS = 20;
const NAME_MAX = 80;

const isText = (v, max) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
const valid = (tiles) => Array.isArray(tiles) && tiles.length <= MAX_TILES && tiles.every((t) => t
  && isText(t.name, NAME_MAX)
  && Array.isArray(t.lights) && t.lights.length > 0 && t.lights.length <= MAX_LIGHTS
  && t.lights.every((id) => isText(id, 64)));

const toJson = (r) => ({ id: PREFIX + r.id, name: r.name, lights: JSON.parse(r.light_ids) });
const list = (userId) => db.prepare('SELECT * FROM user_tiles WHERE user_id = ? ORDER BY id').all(userId).map(toJson);
const find = (userId, id) => list(userId).find((t) => t.id === id);

// Replaces the user's tiles. One that is sent with its id keeps it, so that the
// user's own order and an open app survive a change.
const save = db.transaction((userId, tiles) => {
  const before = new Set(list(userId).map((t) => t.id));
  db.prepare('DELETE FROM user_tiles WHERE user_id = ?').run(userId);
  const insert = db.prepare('INSERT INTO user_tiles (id, user_id, name, light_ids) VALUES (?, ?, ?, ?)');
  for (const t of tiles) {
    const id = before.delete(t.id) ? Number(t.id.slice(PREFIX.length)) : null;
    insert.run(id, userId, t.name.trim(), JSON.stringify([...new Set(t.lights)]));
  }
});

const shared = (lists) => lists[0].filter((x) => lists.every((l) => l.includes(x)));

// One lamp out of several, in the form the app gets lamps in. Lamps the bridge
// cannot reach do not count, unless all of them are lost. Only what every lamp
// can do is offered.
function merge(tile, lamps) {
  const near = lamps.filter((l) => l.reachable);
  const use = near.length ? near : lamps;
  const showing = use.find((l) => l.show);
  return {
    id: tile.id,
    name: tile.name,
    on: use.some((l) => l.on),
    brightness: (use.find((l) => l.on) || use[0]).brightness,
    hasColor: lamps.every((l) => l.hasColor),
    hasTemperature: lamps.every((l) => l.hasTemperature),
    plug: lamps.some((l) => l.plug),
    reachable: near.length > 0,
    outage: near.length ? undefined : lamps.find((l) => l.outage)?.outage,
    effects: shared(lamps.map((l) => l.effects)),
    shows: shared(lamps.map((l) => l.shows)),
    show: showing ? showing.show : null,
    showLeftMs: showing ? showing.showLeftMs : null,
  };
}

// The user's tiles as lamps. `lamps` is every lamp on the bridge; one that has
// been removed from it is left out, and so is a tile with none left.
function view(userId, lamps) {
  const byId = new Map(lamps.map((l) => [l.id, l]));
  return list(userId)
    .map((t) => [t, t.lights.map((id) => byId.get(id)).filter(Boolean)])
    .filter(([, members]) => members.length)
    .map(([t, members]) => merge(t, members));
}

module.exports = { OWN, valid, list, find, save, view };
