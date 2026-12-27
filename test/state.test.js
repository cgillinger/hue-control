const test = require('node:test');
const assert = require('node:assert/strict');
const { sanitizeAction, buildState, MAX_DURATION_MS } = require('../src/hue/state');

test('sanitizeAction keeps known fields and clamps them', () => {
  assert.deepEqual(
    sanitizeAction({ on: true, brightness: 250, mirek: 10, effect: 'candle', durationMs: 9e9, junk: 1 }),
    { on: true, brightness: 100, mirek: 153, effect: 'candle', durationMs: MAX_DURATION_MS }
  );
});

test('sanitizeAction drops wrong types, NaN and unknown effects', () => {
  assert.deepEqual(sanitizeAction({ on: 'yes', brightness: NaN, effect: 'rm -rf', color: { x: 'a', y: 1 } }), {});
  assert.deepEqual(sanitizeAction(null), {});
  assert.deepEqual(sanitizeAction('x'), {});
});

test('buildState translates to CLIP v2 and is empty for an empty body', () => {
  assert.deepEqual(buildState({ on: false }), { on: { on: false } });
  assert.deepEqual(buildState({ brightness: 40, durationMs: 1000 }), {
    dimming: { brightness: 40 },
    dynamics: { duration: 1000 },
  });
  assert.deepEqual(buildState({}), {});
  assert.deepEqual(buildState(undefined), {});
});
