const test = require('node:test');
const assert = require('node:assert/strict');
const guard = require('../src/loginGuard');

test('locks a name+address pair after too many failures, and only that pair', () => {
  const t0 = 1_000_000;
  for (let i = 0; i < guard.MAX_FAILURES - 1; i++) guard.recordFailure('Admin', '10.0.0.1', t0 + i);
  assert.equal(guard.lockedFor('admin', '10.0.0.1', t0 + 50), 0);
  guard.recordFailure('admin', '10.0.0.1', t0 + 60);
  assert.ok(guard.lockedFor('admin', '10.0.0.1', t0 + 61) > 0);
  assert.equal(guard.lockedFor('admin', '10.0.0.2', t0 + 61), 0);
  assert.equal(guard.lockedFor('siri', '10.0.0.1', t0 + 61), 0);
  assert.equal(guard.lockedFor('admin', '10.0.0.1', t0 + 61 + guard.LOCK_MS), 0);
});

test('a successful sign-in clears earlier failures', () => {
  const t0 = 5_000_000;
  for (let i = 0; i < guard.MAX_FAILURES - 1; i++) guard.recordFailure('lova', '10.0.0.3', t0 + i);
  guard.recordSuccess('lova', '10.0.0.3');
  guard.recordFailure('lova', '10.0.0.3', t0 + 100);
  assert.equal(guard.lockedFor('lova', '10.0.0.3', t0 + 101), 0);
});
