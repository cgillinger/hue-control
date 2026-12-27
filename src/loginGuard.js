// Brute-force guard for PIN sign-in. A PIN is only 4–8 digits, so without a
// limit the whole space can be swept in seconds. Failures are counted per
// name + client address; too many inside the window locks that pair out.

const MAX_FAILURES = 10;
const WINDOW_MS = 15 * 60 * 1000;
const LOCK_MS = 15 * 60 * 1000;

const entries = new Map(); // key -> { failures: number[], lockedUntil: number }

const keyOf = (name, ip) => `${String(name).toLowerCase()}|${ip}`;

// Milliseconds left on an active lock, or 0 if the pair may try.
function lockedFor(name, ip, now = Date.now()) {
  const e = entries.get(keyOf(name, ip));
  return e && e.lockedUntil > now ? e.lockedUntil - now : 0;
}

function recordFailure(name, ip, now = Date.now()) {
  const key = keyOf(name, ip);
  const e = entries.get(key) || { failures: [], lockedUntil: 0 };
  e.failures = e.failures.filter((t) => now - t < WINDOW_MS);
  e.failures.push(now);
  if (e.failures.length >= MAX_FAILURES) {
    e.lockedUntil = now + LOCK_MS;
    e.failures = [];
  }
  entries.set(key, e);
}

function recordSuccess(name, ip) {
  entries.delete(keyOf(name, ip));
}

// Drop stale entries so the map cannot grow without bound.
function sweep(now = Date.now()) {
  for (const [key, e] of entries) {
    const live = e.lockedUntil > now || e.failures.some((t) => now - t < WINDOW_MS);
    if (!live) entries.delete(key);
  }
}
setInterval(sweep, WINDOW_MS).unref();

module.exports = { lockedFor, recordFailure, recordSuccess, sweep, MAX_FAILURES, LOCK_MS };
