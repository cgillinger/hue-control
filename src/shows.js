const bridge = require('./hue/bridge');

// Light effects that Hue lamps lack, run from the server one lamp at a time.
// A show is a guest on the lamp: it saves what was there, and whenever anyone
// else gives the lamp a new state it leaves without touching it again.

const LIMITS = {
  lampGapMs: 350, // at most one command per lamp this often
  perSecond: 8, // all shows together; the bridge copes with about 10 for the house
};
// Flashing light can trigger seizures: a lamp never rises sharply more often.
const MAX_FLASHES_PER_SECOND = 3;
const SHARP_RISE = 25; // percentage points of brightness in one command
const WATCH_MS = 5000;
const MAX_FAILURES = 5; // failed commands in a row before giving up

// Replaceable, so tests run on their own clock and their own dice.
const deps = {
  now: () => Date.now(),
  random: () => Math.random(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (t) => clearTimeout(t),
};

// --- choreography -----------------------------------------------------------

const xy = (x, y) => ({ x, y });
const RED = xy(0.675, 0.322);
const ORANGE = xy(0.58, 0.39);
const YELLOW = xy(0.47, 0.47);
const GREEN = xy(0.2, 0.68);
const TEAL = xy(0.17, 0.36);
const BLUE = xy(0.155, 0.08);
const VIOLET = xy(0.25, 0.1);
const MAGENTA = xy(0.42, 0.18);
const NIGHT = xy(0.17, 0.12);
const STORM = xy(0.21, 0.21);
const LIGHTNING = xy(0.29, 0.3);

const between = (lo, hi) => Math.round(lo + deps.random() * (hi - lo));
const pick = (list) => list[Math.min(list.length - 1, Math.floor(deps.random() * list.length))];

// One step: what to send, and how long until the next.
function step(lamp, brightness, color, transition, wait) {
  const state = { dimming: { brightness }, dynamics: { duration: transition } };
  if (lamp.color && color) state.color = { xy: color };
  return { state, wait };
}

function* fireworks(lamp, elapsed, total) {
  const colors = [RED, ORANGE, YELLOW, GREEN, TEAL, BLUE, VIOLET, MAGENTA];
  yield step(lamp, 1, NIGHT, 400, between(800, 1500));
  while (elapsed() < total - 10000) {
    const fade = between(1200, 2500);
    yield step(lamp, between(70, 100), pick(colors), 100, 400);
    yield step(lamp, 1, null, fade, fade + between(200, 2000));
  }
  while (elapsed() < total) { // finale
    yield step(lamp, 100, pick(colors), 0, 400);
    yield step(lamp, 10, null, 300, between(350, 500));
  }
}

function* thunder(lamp) {
  const sky = () => step(lamp, 8, STORM, 400, between(1500, 12000));
  yield sky();
  for (;;) {
    const strikes = deps.random() < 0.3 ? 2 : 1;
    for (let i = 0; i < strikes; i++) {
      yield step(lamp, between(60, 100), LIGHTNING, 0, 350);
      const calm = sky();
      if (i + 1 < strikes) calm.wait = 350;
      yield calm;
    }
  }
}

// Slow colour changes: long transitions, one command every few seconds.
const drift = (colors, inOrder) => function* drifting(lamp) {
  for (let i = 0; ; i++) {
    const ms = between(3000, 8000);
    yield step(lamp, inOrder ? 70 : between(40, 80), inOrder ? colors[i % colors.length] : pick(colors), ms, ms);
  }
};

const needsColor = (lamp) => !!lamp.color;
const TWO_HOURS = 2 * 60 * 60 * 1000;
const SHOWS = {
  fireworks: { durationMs: 60 * 1000, fits: needsColor, script: fireworks },
  thunder: { durationMs: 5 * 60 * 1000, fits: () => true, script: thunder },
  aurora: { durationMs: TWO_HOURS, fits: needsColor, script: drift([GREEN, TEAL, VIOLET]) },
  lava: { durationMs: TWO_HOURS, fits: needsColor, script: drift([RED, ORANGE, MAGENTA]) },
  rainbow: {
    durationMs: TWO_HOURS,
    fits: needsColor,
    script: drift([RED, ORANGE, YELLOW, GREEN, TEAL, BLUE, VIOLET, MAGENTA], true),
  },
};

// The length asked for, within reason, or the show's own.
const MIN_MS = 60 * 1000;
const lengthOf = (show, asked) => (Number.isFinite(asked)
  ? Math.min(TWO_HOURS, Math.max(MIN_MS, Math.round(asked)))
  : SHOWS[show].durationMs);

// Show ids this lamp can run. A plug only switches power, so it gets none.
function supported(light) {
  if (!light.dimming || light.metadata?.archetype === 'plug') return [];
  return Object.keys(SHOWS).filter((id) => SHOWS[id].fits(light));
}

// --- saved state ------------------------------------------------------------

function save(light) {
  return {
    on: !!light.on?.on,
    brightness: light.dimming?.brightness,
    mirek: light.color_temperature?.mirek_valid ? light.color_temperature.mirek : null,
    xy: light.color?.xy,
    effect: light.effects?.status,
  };
}

// Never on:true: a lamp that was on still is, unless someone switched it off.
function restoreState(saved) {
  const state = { dynamics: { duration: 400 } };
  if (!saved.on) state.on = { on: false };
  if (saved.brightness !== undefined) state.dimming = { brightness: saved.brightness };
  if (saved.on && saved.effect && saved.effect !== 'no_effect') state.effects = { effect: saved.effect };
  else if (saved.mirek) state.color_temperature = { mirek: saved.mirek };
  else if (saved.xy) state.color = { xy: saved.xy };
  return state;
}

// --- running ----------------------------------------------------------------

const jobs = new Map(); // light id -> job
const locks = new Map(); // light id -> tail of its queue
const lastSent = new Map(); // light id -> time of its last command
const lastRise = new Map();
let recent = []; // times of all commands within the last second

// Starting something on a lamp (a show, or finder's blinking) takes turns, so
// that two requests cannot both believe the lamp is free.
function exclusive(lightId, fn) {
  const next = (locks.get(lightId) || Promise.resolve()).then(fn);
  locks.set(lightId, next.catch(() => {}));
  return next;
}

// A command that arrives while a show is still starting must win over it.
let sequence = 0;
const interrupted = new Map(); // "light:id", "room:id" or "all" -> sequence
const interrupt = (key) => interrupted.set(key, ++sequence);

function sleep(ms) {
  let timer;
  let done;
  const promise = new Promise((resolve) => {
    done = resolve;
    timer = deps.setTimeout(resolve, ms);
  });
  return { promise, cancel: () => { deps.clearTimeout(timer); done(); } };
}

// A sleep that ending the show cuts short.
async function pause(job, ms) {
  if (job.stopped || ms <= 0) return;
  const nap = sleep(ms);
  job.wake = nap.cancel;
  await nap.promise;
}

// How long until this lamp may be sent this command.
function holdFor(job, state) {
  const now = deps.now();
  recent = recent.filter((t) => now - t < 1000);
  let ms = (lastSent.get(job.lightId) ?? -Infinity) + LIMITS.lampGapMs - now;
  if (recent.length >= LIMITS.perSecond) ms = Math.max(ms, recent[recent.length - LIMITS.perSecond] + 1000 - now);
  if (state.dimming && state.dimming.brightness - job.level >= SHARP_RISE) {
    ms = Math.max(ms, (lastRise.get(job.lightId) ?? -Infinity) + 1000 / MAX_FLASHES_PER_SECOND - now);
  }
  return Math.ceil(ms);
}

// Send when the pace allows. A busy moment delays the step; nothing queues up,
// since each show waits here with one command at a time. `final` is the restore,
// which outlives the show but not a command from someone else.
async function send(job, state, final = false) {
  const dropped = () => (final ? !job.restore : job.stopped);
  for (;;) {
    if (dropped()) return;
    const ms = holdFor(job, state);
    if (ms <= 0) break;
    if (final) await sleep(ms).promise;
    else await pause(job, ms);
  }
  const now = deps.now();
  recent.push(now);
  lastSent.set(job.lightId, now);
  if (state.dimming) {
    if (state.dimming.brightness - job.level >= SHARP_RISE) lastRise.set(job.lightId, now);
    job.level = state.dimming.brightness;
  }
  try {
    await bridge.setLight(job.lightId, state);
    job.failures = 0;
    job.lit = true;
  } catch (err) {
    console.error(`Effekten på ${job.lightId}: ${err.message}`);
    if (++job.failures >= MAX_FAILURES) job.stopped = true;
  }
}

const lastRecall = (scenes, roomId) => Math.max(0, ...scenes
  .filter((s) => s.group?.rid === roomId)
  .map((s) => Date.parse(s.status?.last_recall) || 0));

// Has someone else taken the lamp: switched it off, or recalled a scene in its
// room (a wall switch)? A read that fails says nothing either way.
async function check(job) {
  const [lights, scenes] = await Promise.all([
    bridge.getLights().catch(() => null),
    bridge.getScenes().catch(() => null),
  ]);
  const light = lights?.find((l) => l.id === job.lightId);
  // Never hand back job.done here: run() awaits this, and would wait on itself.
  if (job.lit && light && !light.on?.on) {
    end(job, false);
    // Still off, but not as dark as the show was when it is next lit.
    if (job.saved.brightness !== undefined) {
      await bridge.setLight(job.lightId, { on: { on: false }, dimming: { brightness: job.saved.brightness } });
    }
  } else if (scenes) {
    const latest = lastRecall(scenes, job.roomId);
    if (job.recall === null) job.recall = latest;
    else if (latest > job.recall) end(job, false);
  }
}

function watch(job) {
  job.watcher = deps.setTimeout(async () => {
    await check(job).catch((e) => console.error(`Kunde inte kontrollera ${job.lightId}: ${e.message}`));
    if (!job.stopped && jobs.get(job.lightId) === job) watch(job);
  }, WATCH_MS);
}

async function run(job, light) {
  const { script } = SHOWS[job.show];
  const { durationMs } = job;
  const started = deps.now();
  job.endsAt = started + durationMs;
  const elapsed = () => deps.now() - started;
  try {
    watch(job);
    // The one command that may light the lamp. It carries the first step, so a
    // lamp that was off does not flash its old brightness first.
    let opening = { on: { on: true }, ...(light.effects && { effects: { effect: 'no_effect' } }) };
    for (const { state, wait } of script(light, elapsed, durationMs)) {
      if (job.stopped || elapsed() >= durationMs) break;
      await send(job, { ...opening, ...state });
      opening = {};
      await pause(job, Math.min(wait, durationMs - elapsed()));
    }
    // Ran out on its own: look once more before putting anything back.
    if (!job.stopped) await check(job);
    await send(job, restoreState(job.saved), true);
  } catch (err) {
    console.error(`Effekten på ${job.lightId} avbröts: ${err.message}`);
  } finally {
    deps.clearTimeout(job.watcher);
    if (jobs.get(job.lightId) === job) jobs.delete(job.lightId);
  }
}

function fail(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

// Returns { durationMs }; throws UNKNOWN_SHOW, NO_LAMP or UNSUPPORTED.
async function start(lightId, show, asked) {
  if (!Object.hasOwn(SHOWS, show)) throw fail('UNKNOWN_SHOW', 'Okänd effekt');
  const durationMs = lengthOf(show, asked);
  const since = sequence;
  return exclusive(lightId, async () => {
    const [lights, map] = await Promise.all([bridge.getLights(), bridge.lightRoomMap()]);
    let light = lights.find((l) => l.id === lightId);
    if (!light) throw fail('NO_LAMP', 'Lampan finns inte');
    if (!supported(light).includes(show)) throw fail('UNSUPPORTED', 'Lampan klarar inte den effekten');
    const roomId = map.get(lightId);

    // A running show hands over what it saved, not the colours it shows now.
    const previous = jobs.get(lightId);
    const inherited = previous && previous.restore ? previous.saved : null;
    if (previous) {
      previous.restore = false;
      await end(previous, false);
    }
    // Let the blinking restore first, then read what is really there.
    await require('./finder').stop(lightId);
    light = (await bridge.getLights()).find((l) => l.id === lightId) || light;
    const scenes = await bridge.getScenes().catch(() => null);

    const overtaken = [`light:${lightId}`, `room:${roomId}`, 'all'].some((k) => interrupted.get(k) > since);
    if (!overtaken) {
      const job = {
        lightId, roomId, show, durationMs,
        saved: inherited || save(light),
        recall: scenes && lastRecall(scenes, roomId),
        level: light.on?.on ? light.dimming.brightness : 0,
        failures: 0, lit: false, stopped: false, restore: true, wake: () => {},
      };
      jobs.set(lightId, job);
      job.done = run(job, light);
    }
    return { durationMs };
  });
}

// Resolves once no more commands will come from the show.
function end(job, restore) {
  if (!restore) job.restore = false;
  job.stopped = true;
  job.wake();
  return job.done;
}

function endLamp(lightId, restore) {
  interrupt(`light:${lightId}`);
  const job = jobs.get(lightId);
  return job ? end(job, restore) : Promise.resolve();
}

const stop = (lightId) => endLamp(lightId, true);
// Before another command: end without restoring. Both resolve to the brightness
// from before the show, since a command that says nothing about brightness would
// otherwise leave the lamp as dark as the show happened to be.
async function yieldTo(lightId) {
  const before = jobs.get(lightId)?.saved.brightness;
  await endLamp(lightId, false);
  return before;
}
async function yieldRoom(roomId) {
  interrupt(`room:${roomId}`);
  const ended = [...jobs.values()].filter((j) => j.roomId === roomId);
  await Promise.all(ended.map((j) => end(j, false)));
  return ended.map((j) => ({ lightId: j.lightId, brightness: j.saved.brightness }));
}
// After a room command without a brightness of its own.
const relevel = (ended) => Promise.all(ended
  .filter((e) => e.brightness !== undefined)
  .map((e) => bridge.setLight(e.lightId, { dimming: { brightness: e.brightness } })
    .catch((err) => console.error(`Kunde inte återställa ljusstyrkan på ${e.lightId}: ${err.message}`))));
function stopAll() {
  interrupt('all');
  return Promise.all([...jobs.values()].map((j) => end(j, true)));
}
// For finder, which already holds the lamp's turn: end with restore.
const clear = (lightId) => (jobs.has(lightId) ? end(jobs.get(lightId), true) : Promise.resolve());

function running(lightId) {
  const job = jobs.get(lightId);
  return job && !job.stopped ? job.show : null;
}

// Milliseconds left of the running show, or null.
const remaining = (lightId) => (running(lightId) ? Math.max(0, jobs.get(lightId).endsAt - deps.now()) : null);

module.exports = {
  remaining, start, stop, yieldTo, yieldRoom, relevel, stopAll, clear, running, supported, exclusive,
  deps, LIMITS, MAX_FLASHES_PER_SECOND, SHOWS,
};
