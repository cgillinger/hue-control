const test = require('node:test');
const assert = require('node:assert/strict');
require('./helpers').useTempDb();

const bridge = require('../src/hue/bridge');
const shows = require('../src/shows');
const finder = require('../src/finder');

// A stubbed bridge and a clock that only moves when a test says so.
let lights;
let scenes;
let writes;
let failReads;
let failWrites;
let now = 0;
let timers = [];

Object.assign(shows.deps, {
  now: () => now,
  random: () => 0.5,
  setTimeout: (fn, ms) => { const t = { fn, at: now + ms }; timers.push(t); return t; },
  clearTimeout: (t) => { timers = timers.filter((x) => x !== t); },
});

const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(setImmediate); };
async function advance(ms) {
  const until = now + ms;
  await settle();
  for (;;) {
    const next = timers.filter((t) => t.at <= until).sort((a, b) => a.at - b.at)[0];
    if (!next) break;
    timers = timers.filter((t) => t !== next);
    now = next.at;
    next.fn();
    await settle();
  }
  now = until;
}
// Run something that waits on the fake clock.
async function during(promise, ms = 2000) {
  await advance(ms);
  return promise;
}

const read = async (value) => {
  if (failReads) throw new Error('svarar inte');
  return structuredClone(value);
};
bridge.getLights = () => read(lights);
bridge.getScenes = () => read(scenes);
bridge.lightRoomMap = async () => new Map(lights.map((l) => [l.id, l.room]));
bridge.setLight = async (id, state) => {
  writes.push({ id, state, at: now });
  if (failWrites) throw new Error('nej');
  const light = lights.find((l) => l.id === id);
  for (const [k, v] of Object.entries(state)) light[k] = { ...light[k], ...v };
};

const colorLamp = (id, room = 'room1') => ({
  id, room, on: { on: true }, dimming: { brightness: 42 }, color: { xy: { x: 0.3, y: 0.3 } },
  color_temperature: { mirek: null, mirek_valid: false }, effects: { status: 'candle' }, metadata: {},
});
const RESTORED = {
  dynamics: { duration: 400 }, dimming: { brightness: 42 }, effects: { effect: 'candle' },
};
const of = (id) => writes.filter((w) => w.id === id);
const last = (id) => of(id).at(-1).state;

test.beforeEach(async () => {
  failReads = failWrites = false;
  await during(shows.stopAll(), 10000);
  await advance(10000);
  timers = [];
  lights = [colorLamp('a'), colorLamp('b', 'room2')];
  scenes = [{ group: { rid: 'room1' }, status: { last_recall: '2026-12-01T00:00:00Z' } }];
  writes = [];
});
test.after(() => during(shows.stopAll(), 10000));

test('which lamps get which shows', () => {
  assert.deepEqual(shows.supported(lights[0]), ['fireworks', 'thunder', 'aurora', 'lava', 'rainbow']);
  assert.deepEqual(shows.supported({ dimming: {} }), ['thunder']);
  assert.deepEqual(shows.supported({ on: {} }), []);
  assert.deepEqual(shows.supported({ dimming: {}, color: {}, metadata: { archetype: 'plug' } }), []);
});

test('rules 1 and 2: the effect is cleared, only the first command lights, and the end restores', async () => {
  assert.deepEqual(await shows.start('a', 'fireworks'), { durationMs: 60000 });
  await advance(70000);
  assert.deepEqual(writes[0].state.on, { on: true });
  assert.deepEqual(writes[0].state.effects, { effect: 'no_effect' });
  assert.equal(writes[0].state.dimming.brightness, 1); // dark sky from the start
  assert.ok(writes.slice(1).every((w) => !w.state.on));
  assert.deepEqual(last('a'), RESTORED);
  assert.equal(shows.running('a'), null);
});

test('rule 1: DELETE and shutdown restore; a lamp that was off is put out again', async () => {
  lights[0] = { ...colorLamp('a'), on: { on: false }, color_temperature: { mirek: 300, mirek_valid: true } };
  await shows.start('a', 'lava');
  await advance(1000);
  await during(shows.stop('a'));
  assert.deepEqual(last('a'), {
    dynamics: { duration: 400 }, on: { on: false }, dimming: { brightness: 42 }, color_temperature: { mirek: 300 },
  });
  await shows.start('b', 'aurora');
  await advance(1000);
  await during(shows.stopAll());
  assert.deepEqual(last('b'), RESTORED);
});

test('rule 3: yielding a lamp or its room restores nothing and spares other rooms', async () => {
  await shows.start('a', 'rainbow');
  await shows.start('b', 'rainbow');
  await advance(1000);
  await shows.yieldRoom('room1');
  const count = of('a').length;
  await advance(20000);
  assert.equal(of('a').length, count);
  assert.equal(shows.running('b'), 'rainbow');
  await shows.yieldTo('b');
  const countB = of('b').length;
  await advance(20000);
  assert.equal(of('b').length, countB);
});

test('rule 3: a command that arrives while a show is starting wins', async () => {
  const starting = shows.start('a', 'lava');
  await shows.yieldRoom('room1');
  await starting;
  await advance(5000);
  assert.equal(writes.length, 0);
});

test('rule 4: finder and a show take over from each other with restore', async () => {
  await shows.start('a', 'lava');
  await advance(1000);
  const finding = finder.start('a', { intervalMs: 100000, blinks: 2 });
  await advance(1000);
  await finding;
  await settle();
  assert.deepEqual(of('a').at(-2).state, RESTORED);
  assert.equal(shows.running('a'), null);
  // The blink switched the lamp off; the show must see it restored, not off.
  await during(shows.start('a', 'lava'));
  await during(shows.stop('a'));
  assert.equal(last('a').on, undefined);
});

for (const [what, happen] of [
  ['the lamp is switched off', () => { lights[0].on = { on: false }; }],
  ['a scene is recalled in the room', () => { scenes[0].status.last_recall = '2026-12-02T00:00:00Z'; }],
]) {
  test(`rule 5: ends without restoring when ${what}`, async () => {
    await shows.start('a', 'lava');
    await advance(6000);
    happen();
    await advance(5000);
    assert.equal(shows.running('a'), null);
    assert.ok(!writes.some((w) => w.state.effects?.effect === 'candle'));
  });
}

test('rule 5: a scene elsewhere or a failed read does not stop; repeated failed commands do', async () => {
  await shows.start('a', 'lava');
  await advance(1000);
  scenes.push({ group: { rid: 'room2' }, status: { last_recall: '2026-12-02T00:00:00Z' } });
  await advance(6000);
  failReads = true;
  await advance(12000);
  assert.equal(shows.running('a'), 'lava');
  failWrites = true;
  await advance(60000);
  assert.equal(shows.running('a'), null);
});

test('rule 6: at most one command per lamp per 350 ms and 8 per second in all', async () => {
  lights = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => colorLamp(id));
  for (const l of lights) await shows.start(l.id, 'fireworks');
  await advance(59000);
  for (const l of lights) {
    const at = of(l.id).map((w) => w.at);
    assert.ok(at.length > 10);
    assert.ok(at.every((t, i) => !i || t - at[i - 1] >= 350));
  }
  assert.ok(writes.every((w, i) => i < 8 || w.at - writes[i - 8].at >= 1000));
});

test('rule 6: a lamp never flashes more than 3 times a second, whatever the pace', async () => {
  const gap = shows.LIMITS.lampGapMs;
  Object.assign(shows.LIMITS, { lampGapMs: 0, perSecond: 1000 });
  const script = shows.SHOWS.thunder.script;
  shows.SHOWS.thunder.script = function* strobe() {
    for (;;) {
      yield { state: { dimming: { brightness: 100 } }, wait: 10 };
      yield { state: { dimming: { brightness: 1 } }, wait: 10 };
    }
  };
  try {
    await shows.start('a', 'thunder');
    await advance(3000);
    const flashes = of('a').filter((w) => w.state.dimming?.brightness === 100).map((w) => w.at);
    assert.ok(flashes.length >= 8);
    assert.ok(flashes.every((t, i) => i < shows.MAX_FLASHES_PER_SECOND || t - flashes[i - 3] >= 999));
  } finally {
    await during(shows.stopAll());
    shows.SHOWS.thunder.script = script;
    Object.assign(shows.LIMITS, { lampGapMs: gap, perSecond: 8 });
  }
});

test('rule 7: a new show keeps the original state, and two starts leave one loop', async () => {
  await Promise.all([during(shows.start('a', 'lava')), shows.start('a', 'aurora')]);
  await advance(10000);
  assert.equal(shows.running('a'), 'aurora');
  await during(shows.start('a', 'rainbow'));
  await advance(10000);
  const before = of('a').length;
  await advance(30000);
  assert.ok(of('a').length - before <= 11, 'one loop, one step every 3 s or more');
  await during(shows.stop('a'));
  assert.deepEqual(last('a'), RESTORED);
});

test('rule 5: switched off just before a show runs out, it still finishes and restores nothing', async () => {
  const { durationMs } = shows.SHOWS.fireworks;
  shows.SHOWS.fireworks.durationMs = 3000;
  try {
    await shows.start('a', 'fireworks');
    await advance(1000);
    lights[0].on = { on: false };
    await advance(10000);
    let settled = false;
    shows.yieldTo('a').then(() => { settled = true; });
    await advance(100);
    assert.ok(settled);
    assert.equal(shows.running('a'), null);
    assert.ok(!writes.some((w) => w.state.effects?.effect === 'candle'));
  } finally {
    shows.SHOWS.fireworks.durationMs = durationMs;
  }
});

test('rule 1: a plain colour comes back as it was', async () => {
  lights[0].effects = { status: 'no_effect' };
  await shows.start('a', 'lava');
  await advance(1000);
  await during(shows.stop('a'));
  assert.deepEqual(last('a'), {
    dynamics: { duration: 400 }, dimming: { brightness: 42 }, color: { xy: { x: 0.3, y: 0.3 } },
  });
});
