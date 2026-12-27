// Shared translation between the app's simple light-control vocabulary and the
// CLIP v2 payloads, used by both the control routes and the scheduler.

// Effects supported by CLIP v2. The bridge rejects effects a given lamp can't do;
// this is just an allow-list so we never forward arbitrary strings.
const EFFECTS = new Set([
  'no_effect', 'candle', 'fire', 'prism', 'sparkle', 'opal',
  'glisten', 'cosmos', 'sunbeam', 'enchant', 'underwater',
]);

const MAX_DURATION_MS = 6000000; // ~100 minutes, the bridge's dynamics cap

// Keep only known, well-typed fields — used before persisting a schedule action.
function sanitizeAction(input) {
  const a = {};
  if (!input || typeof input !== 'object') return a;
  if (typeof input.on === 'boolean') a.on = input.on;
  if (Number.isFinite(input.brightness)) a.brightness = clamp(input.brightness, 0, 100);
  if (Number.isFinite(input.mirek)) a.mirek = Math.round(clamp(input.mirek, 153, 500));
  if (input.color && Number.isFinite(input.color.x) && Number.isFinite(input.color.y)) {
    a.color = { x: clamp(input.color.x, 0, 1), y: clamp(input.color.y, 0, 1) };
  }
  if (typeof input.effect === 'string' && EFFECTS.has(input.effect)) a.effect = input.effect;
  if (Number.isFinite(input.durationMs) && input.durationMs > 0) {
    a.durationMs = Math.min(Math.round(input.durationMs), MAX_DURATION_MS);
  }
  return a;
}

// Build a CLIP v2 light/group state payload from the simple input shape.
function buildState(input) {
  const a = sanitizeAction(input);
  const state = {};
  if (typeof a.on === 'boolean') state.on = { on: a.on };
  if (typeof a.brightness === 'number') state.dimming = { brightness: a.brightness };
  if (typeof a.mirek === 'number') state.color_temperature = { mirek: a.mirek };
  if (a.color) state.color = { xy: { x: a.color.x, y: a.color.y } };
  if (a.effect) state.effects = { effect: a.effect };
  if (typeof a.durationMs === 'number') state.dynamics = { duration: a.durationMs };
  return state;
}

function clamp(n, lo, hi) {
  return Math.max(lo, Math.min(hi, n));
}

module.exports = { EFFECTS, MAX_DURATION_MS, sanitizeAction, buildState };
