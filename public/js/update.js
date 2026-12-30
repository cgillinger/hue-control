import { api } from './api.js';

// Keeps an installed app up to date by itself. The page knows which build it
// came from; when the server has another one, the page is loaded again.

const meta = (name) => document.querySelector(`meta[name="${name}"]`)?.content || '';
const BUILD = meta('app-build');
const EVERY_MS = 5 * 60 * 1000;
const IDLE_MS = 8000; // do not pull the page away from under a finger

export const versionText = `Version ${meta('app-version')} (${BUILD})`;

let lastTouch = 0;
let waiting = null;

// A half-written form must survive; the update waits until it is closed.
const busy = () => Date.now() - lastTouch < IDLE_MS || !!document.querySelector('.form, .sorting, input[type=password]:focus, input:not([type=range]):focus');

function reloadWhenIdle(build) {
  // Once per build: if the page still comes back old, do not loop.
  if (waiting || sessionStorage.getItem('reloaded-for') === build) return;
  const attempt = () => {
    if (busy()) return;
    clearInterval(waiting);
    sessionStorage.setItem('reloaded-for', build);
    location.reload();
  };
  waiting = setInterval(attempt, 2000);
  attempt();
}

async function check() {
  if (document.hidden || waiting) return;
  try {
    const { build } = await api.version();
    if (build && build !== BUILD) reloadWhenIdle(build);
  } catch {
    /* offline or restarting: ask again later */
  }
}

export function keepUpdated() {
  for (const type of ['pointerdown', 'input', 'keydown']) {
    addEventListener(type, () => { lastTouch = Date.now(); }, { passive: true, capture: true });
  }
  document.addEventListener('visibilitychange', check);
  setInterval(check, EVERY_MS);
  check();
}
