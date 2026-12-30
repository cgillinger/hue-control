const bridge = require('./hue/bridge');

// "Find this lamp": blink it at a steady pace, then put it back as it was.
// A plug gets a slow, short run, since whatever is plugged in loses power.
const LAMP = { intervalMs: 1000, blinks: 30 };
const PLUG = { intervalMs: 3000, blinks: 6 };

const active = new Map(); // light id -> { restore, wake, done }

const durationOf = ({ intervalMs, blinks }) => intervalMs * blinks;

async function run(light, pace, job) {
  const was = !!light.on?.on;
  const set = (on) => bridge.setLight(light.id, { on: { on }, ...(light.dimming && { dynamics: { duration: 0 } }) });
  try {
    for (let i = 0; i < pace.blinks && !job.stopped; i++) {
      await set(i % 2 ? was : !was);
      if (!job.stopped) {
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, pace.intervalMs);
          job.wake = () => { clearTimeout(timer); resolve(); };
        });
      }
    }
  } catch (err) {
    console.error(`Blinkningen av ${light.id} avbröts: ${err.message}`);
  } finally {
    // Someone else has given the lamp a new state: leave that alone.
    if (job.restore) await set(was).catch((e) => console.error(`Kunde inte återställa ${light.id}: ${e.message}`));
    active.delete(light.id);
  }
}

// Returns how long it will blink. Asking again while it blinks starts over.
// Takes turns with the shows: a running one is ended and restored first, so
// that neither saves the other's half-way state.
function start(lightId, pace) {
  const shows = require('./shows'); // required late: the two need each other
  return shows.exclusive(lightId, () => begin(shows, lightId, pace));
}

async function begin(shows, lightId, pace) {
  await stop(lightId);
  await shows.clear(lightId);
  const light = (await bridge.getLights()).find((l) => l.id === lightId);
  if (!light) return null;
  if (active.has(lightId)) return null; // another request got here first
  const chosen = pace || (light.metadata?.archetype === 'plug' ? PLUG : LAMP);
  const job = { restore: true, stopped: false, wake: () => {} };
  active.set(lightId, job);
  job.done = run(light, chosen, job);
  return durationOf(chosen);
}

function end(lightId, restore) {
  const job = active.get(lightId);
  if (!job) return Promise.resolve();
  if (!restore) job.restore = false;
  job.stopped = true;
  job.wake();
  return job.done;
}

const stop = (lightId) => end(lightId, true);
// Before another command to the lamp: end the blinking without restoring.
const yieldTo = (lightId) => end(lightId, false);
const all = (fn) => Promise.all([...active.keys()].map(fn));

module.exports = { start, stop, yieldTo, stopAll: () => all(stop), yieldAll: () => all(yieldTo) };
