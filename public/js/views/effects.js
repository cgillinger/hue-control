import { el, toast, debounce } from '../dom.js';
import { api } from '../api.js';
import { sinceText } from './lamps.js';

// Friendly labels + a vibe colour for each CLIP v2 effect. Pad colours are
// content (the effect's own mood), intentionally independent of the UI theme.
const EFFECT_META = {
  no_effect: { label: 'Vanligt', c: '#cfd6e6', icon: '○' },
  candle: { label: 'Levande ljus', c: '#ff9d3c', icon: '🕯️' },
  fire: { label: 'Eld', c: '#ff5a2c', icon: '🔥' },
  prism: { label: 'Prisma', c: '#b46bff', icon: '🌈' },
  sparkle: { label: 'Gnistra', c: '#ffe14d', icon: '✨' },
  opal: { label: 'Opal', c: '#7fe3d4', icon: '🫧' },
  glisten: { label: 'Skimmer', c: '#ff8fd1', icon: '💫' },
  cosmos: { label: 'Kosmos', c: '#5c7cff', icon: '🌌' },
  sunbeam: { label: 'Solstråle', c: '#ffd166', icon: '🌞' },
  enchant: { label: 'Förtrollning', c: '#9b8cff', icon: '🔮' },
  underwater: { label: 'Under vattnet', c: '#28c2ff', icon: '🌊' },
};

// Server-run shows, offered next to the lamp's own effects.
const SHOW_META = {
  fireworks: { label: 'Fyrverkeri', c: '#ff4fa3', icon: '🎆' },
  thunder: { label: 'Åska', c: '#8fa8ff', icon: '⛈️' },
  aurora: { label: 'Norrsken', c: '#3ee6a0', icon: '🌠' },
  lava: { label: 'Lava', c: '#ff4a1c', icon: '🌋' },
  rainbow: { label: 'Regnbågsresa', c: '#ffb020', icon: '🎡' },
};

// How long a show lasts: finer steps where it matters. Remembered on the phone.
const MINUTES = [1, 2, 3, 5, 10, 15, 20, 30, 45, 60, 90, 120];
const savedMinutes = () => {
  const i = MINUTES.indexOf(Number(localStorage.getItem('show-minutes')));
  return i < 0 ? MINUTES.indexOf(5) : i;
};
const minutesText = (m) => (m < 60 ? `${m} min` : `${String(m / 60).replace('.', ',')} tim`);

// Swatches: the hex is both what the screen shows and what the lamp is given.
// `kelvin` marks the whites, sent as a colour temperature where the lamp has one.
const WARM = { label: 'Varmvitt', hex: '#ffb46b', kelvin: 2700 };
const NEUTRAL = { label: 'Neutralvitt', hex: '#ffe4ce', kelvin: 4000 };
const COOL = { label: 'Kallvitt', hex: '#d6e4ff', kelvin: 6500 };
const COLOURS = [
  WARM, COOL,
  { label: 'Röd', hex: '#ff2b2b' },
  { label: 'Orange', hex: '#ff8a1f' },
  { label: 'Gul', hex: '#ffd21f' },
  { label: 'Grön', hex: '#2fd04f' },
  { label: 'Turkos', hex: '#1fd6c4' },
  { label: 'Blå', hex: '#2a5bff' },
  { label: 'Lila', hex: '#8a3dff' },
  { label: 'Rosa', hex: '#ff4fb0' },
];

// sRGB hex to CIE xy, the colour space of the bridge.
function hexToXy(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v > 0.04045 ? ((v + 0.055) / 1.055) ** 2.4 : v / 12.92;
  });
  const X = r * 0.4124 + g * 0.3576 + b * 0.1805;
  const Y = r * 0.2126 + g * 0.7152 + b * 0.0722;
  const Z = r * 0.0193 + g * 0.1192 + b * 0.9505;
  const round = (n) => Math.round((n / (X + Y + Z)) * 10000) / 10000;
  return { x: round(X), y: round(Y) };
}

function colourState(light, colour) {
  const state = colour.kelvin && light.hasTemperature
    ? { on: true, mirek: Math.round(1e6 / colour.kelvin) }
    : { on: true, color: hexToXy(colour.hex) };
  // Clear a native effect, or the lamp keeps playing it over the new colour.
  if (light.effects?.includes('no_effect')) state.effect = 'no_effect';
  return state;
}

const REFRESH_MS = 10000;

// --- small parts ------------------------------------------------------------

// "Av" and "På" side by side with the current one marked, so that a word on a
// button is never both a state and a promise. `value` is true, false or null
// (some on, some off). `choose` does the work; if it fails the mark goes back.
function powerButtons(label, choose) {
  let value = null;
  const buttons = [[false, 'Av'], [true, 'På']].map(([on, text]) => el('button', {
    class: 'power-btn', text, 'data-on': String(on), onclick: async () => {
      const before = value;
      set(on);
      try {
        await choose(on);
      } catch (err) {
        set(before);
        toast(err.message, true);
      }
    },
  }));
  function set(next) {
    value = next;
    buttons.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.on === String(next))));
  }
  return { node: el('div', { class: 'power', role: 'group', 'aria-label': label }, buttons), set };
}

// Blinking a lamp to see which one it is: tap its name, tap again to stop.
// A plug cuts the power to whatever is in it, so an admin, who sees every plug
// in the house, is asked first.
function blinker(user) {
  let current = null; // { id, timer }
  const listeners = new Set();
  const tell = () => listeners.forEach((fn) => fn(current?.id));
  const clear = () => { clearTimeout(current?.timer); current = null; tell(); };
  return {
    onChange: (fn) => { listeners.clear(); listeners.add(fn); },
    id: () => current?.id,
    async tap(light) {
      try {
        const before = current?.id;
        if (before) {
          clear();
          await api.stopFinding(before);
          if (before === light.id) return;
        }
        if (light.plug && user.role === 'admin' && !confirm(
          `"${light.name}" är ett smart uttag. Det som är inkopplat slås av och på några gånger. Fortsätta?`)) return;
        const { durationMs } = await api.findLight(light.id);
        current = { id: light.id, timer: setTimeout(clear, durationMs) };
        tell();
        toast(light.reachable === false
          ? 'Lampan nås inte, så den kanske inte blinkar'
          : 'Blinkar. Tryck på namnet igen för att sluta.', light.reachable === false);
      } catch (err) {
        toast(err.message, true);
      }
    },
  };
}

const backButton = (text) => el('button', { class: 'back', onclick: () => history.back() }, [
  el('span', { class: 'back-mark', 'aria-hidden': 'true' }), el('span', { text })]);

const nativeEffects = (light) => (light.effects || []).filter((e) => EFFECT_META[e]);
const shows = (light) => (light.shows || []).filter((x) => SHOW_META[x]);
const colours = (light) => (light.hasColor ? COLOURS : light.hasTemperature ? [WARM, NEUTRAL, COOL] : []);
const hasMore = (light) => typeof light.brightness === 'number'
  || colours(light).length > 0 || nativeEffects(light).length > 1 || shows(light).length > 0;

function statusText(light) {
  if (light.reachable === false) return 'Nås inte. Är strömmen på?';
  if (light.show && SHOW_META[light.show]) {
    const left = Math.ceil((light.showLeftMs || 0) / 60000);
    return `${SHOW_META[light.show].label}, ${minutesText(left)} kvar`;
  }
  return '';
}

// A list of tiles that the user can put in their own order. While sorting, a
// tile shows only its name and a handle, so the whole list fits on the screen.
// The handle is dragged, or moved with the arrow keys. Every move is saved.
function sortable(tiles, scope) { // tiles: Map(id -> { node })
  const list = el('div', { class: 'lamps' }, [...tiles.values()].map((t) => t.node));
  if (tiles.size < 2) return [list];
  const ids = () => [...list.children].map((n) => [...tiles].find(([, t]) => t.node === n)[0]);
  let saved = ids().join();
  const save = async () => {
    const now = ids();
    if (now.join() === saved) return;
    try {
      await api.setOrder(scope, now);
      saved = now.join();
    } catch (err) {
      toast(err.message, true);
    }
  };

  for (const { node } of tiles.values()) {
    const name = node.querySelector('.lamp-label').textContent;
    const handle = el('button', { class: 'handle', 'aria-label': `Flytta ${name}. Dra, eller använd piltangenterna.` },
      el('span', { class: 'grip', 'aria-hidden': 'true' }));
    const drop = () => {
      if (!node.classList.contains('dragged')) return;
      node.classList.remove('dragged');
      save();
    };
    handle.addEventListener('pointerdown', (e) => {
      handle.setPointerCapture(e.pointerId);
      node.classList.add('dragged');
    });
    handle.addEventListener('pointermove', (e) => {
      if (!node.classList.contains('dragged')) return;
      const over = document.elementFromPoint(e.clientX, e.clientY)?.closest('.lamp');
      if (!over || over === node || over.parentNode !== list) return;
      // Only past the middle, or tiles of different height would swap to and fro.
      const box = over.getBoundingClientRect();
      const down = !!(node.compareDocumentPosition(over) & Node.DOCUMENT_POSITION_FOLLOWING);
      const sameRow = Math.abs(box.top - node.getBoundingClientRect().top) < 4;
      const past = sameRow
        ? (e.clientX > box.left + box.width / 2) === down
        : (e.clientY > box.top + box.height / 2) === down;
      // Move the neighbour, not the dragged tile: that would drop the capture.
      if (past) list.insertBefore(over, down ? node : node.nextSibling);
    });
    handle.addEventListener('pointerup', drop);
    handle.addEventListener('pointercancel', drop);
    handle.addEventListener('keydown', (e) => {
      const back = e.key === 'ArrowUp' || e.key === 'ArrowLeft';
      if (!back && e.key !== 'ArrowDown' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      const other = back ? node.previousSibling : node.nextSibling;
      if (other) list.insertBefore(other, back ? node.nextSibling : node);
      save();
    });
    node.querySelector('.lamp-name').after(handle);
  }

  const toggle = el('button', { class: 'btn sort-btn', text: 'Ändra ordning', onclick: () => {
    const on = list.classList.toggle('sorting');
    toggle.textContent = on ? 'Klar' : 'Ändra ordning';
    toggle.classList.toggle('btn-primary', on);
    // Names blink lamps or open rooms: not while sorting.
    list.querySelectorAll('.lamp-name').forEach((n) => { n.disabled = on; });
  } });
  return [list, toggle];
}

// A large brightness slider for a lamp's tile. A tap or a sideways drag anywhere
// on it counts, while an up or down swipe that starts on it scrolls the page.
// Two quick taps give full brightness. `send(value)` does the work; it is called
// while dragging, one at a time. The pace is what the bridge can pass on to a
// lamp of two bulbs (some ten commands a second); faster only builds a queue.
const DIM_PACE_MS = 200;
const DOUBLE_TAP = { ms: 350, px: 40 };
const DIM_HOLD_MS = 3000; // a refresh may be older than the last command
function dimmer(label, send) {
  const input = el('input', { type: 'range', min: '1', max: '100', 'aria-label': `Ljusstyrka, ${label}` });
  const text = el('span', { class: 'dimmer-text', 'aria-hidden': 'true' });
  const node = el('div', { class: 'dimmer' }, [input, el('span', { class: 'dimmer-fill' }), text]);
  let known = 1; // from the bridge, or the last value it took
  let wanted = null;
  let working = false;
  let sending = null;
  let lastTap = null; // { at, x }
  let start = null; // { x, y, dragging }
  let quietUntil = 0;

  function draw(value) {
    input.value = String(Math.round(value));
    text.textContent = `${input.value} %`;
    input.setAttribute('aria-valuetext', text.textContent);
    node.style.setProperty('--level', `${input.value}%`);
    node.classList.toggle('high', value > 50);
  }
  async function work() {
    while (wanted !== null) {
      const value = wanted;
      wanted = null;
      const pace = new Promise((r) => setTimeout(r, DIM_PACE_MS));
      try {
        sending = send(value);
        await sending;
        known = value;
      } catch (err) {
        toast(err.message, true);
        if (wanted === null && !start?.dragging) draw(known);
      }
      quietUntil = Date.now() + DIM_HOLD_MS;
      await pace;
    }
    working = false;
  }
  function choose(value) {
    draw(value);
    wanted = Number(input.value);
    if (working) return;
    working = true;
    work();
  }
  const at = (e) => {
    const box = node.getBoundingClientRect();
    return Math.min(100, Math.max(1, ((e.clientX - box.left) / box.width) * 100));
  };

  input.addEventListener('input', () => choose(Number(input.value))); // arrow keys
  node.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary || e.button) return;
    start = { x: e.clientX, y: e.clientY, dragging: false };
    node.setPointerCapture(e.pointerId);
  });
  node.addEventListener('pointermove', (e) => {
    if (!start || !e.isPrimary) return;
    const dx = Math.abs(e.clientX - start.x);
    if (dx > 6 && dx > Math.abs(e.clientY - start.y)) start.dragging = true;
    if (start.dragging) choose(at(e));
  });
  node.addEventListener('pointerup', (e) => {
    if (!start || !e.isPrimary) return;
    const tap = start.dragging ? null : { at: e.timeStamp, x: e.clientX };
    const second = tap && lastTap && tap.at - lastTap.at < DOUBLE_TAP.ms && Math.abs(tap.x - lastTap.x) < DOUBLE_TAP.px;
    start = null;
    lastTap = second ? null : tap;
    choose(second ? 100 : at(e));
  });
  node.addEventListener('pointercancel', () => { start = null; });

  return {
    node,
    set(value) {
      if (start || working || Date.now() < quietUntil) return;
      known = value;
      draw(value);
    },
    // Before the lamp is switched: a waiting value would light it again.
    async settle() {
      wanted = null;
      await sending?.catch(() => {}); // already reported
    },
  };
}

// With large sliders, more lamps than fit on a phone's screen are put on pages
// beside each other (base.css): swipe sideways, or tap a dot. A swipe that starts
// on a slider dims instead. `turned` is told the page, to come back to it.
const PER_PAGE = 3;
function pager(list, turned) {
  const count = () => Math.ceil(list.children.length / PER_PAGE);
  const step = () => list.clientWidth + parseFloat(getComputedStyle(list).columnGap);
  const now = () => Math.round(list.scrollLeft / step());
  const go = (page, behavior = 'smooth') => list.scrollTo({ left: page * step(), behavior });
  const buttons = Array.from({ length: count() }, (_, i) => el('button', {
    class: 'page-dot', 'aria-label': `Sida ${i + 1} av ${count()}`, onclick: () => go(i),
  }));
  const mark = () => {
    buttons.forEach((b, i) => b.setAttribute('aria-current', String(i === now())));
    turned(now());
  };
  list.classList.add('paged');
  list.addEventListener('scroll', mark);
  return { node: el('nav', { class: 'page-dots', 'aria-label': 'Sidor' }, buttons), go, now, mark };
}

// --- one lamp in the room: which it is, on or off, and the way to the rest ---

function lampTile(first, { blink, open, changed, switched, dimmers }) {
  let light = first;
  const name = el('button', { class: 'lamp-name', onclick: () => blink.tap(light) }, [
    el('span', { class: 'lamp-label', text: first.name || 'Lampa' }), el('span', { class: 'lamp-status' })]);
  const power = powerButtons(first.name || 'Lampa', async (on) => {
    if (dim) await dim.settle();
    await api.setLight(light.id, { on });
    switched({ on });
    warnIfLost();
    changed();
  });
  const warnIfLost = () => {
    if (light.reachable === false) toast('Lampan nås inte, så den kanske inte reagerar', true);
  };
  const dim = dimmers && typeof first.brightness === 'number' && dimmer(first.name || 'Lampa', async (brightness) => {
    // Fade for as long as until the next command, so that a drag is even.
    await api.setLight(light.id, { on: true, brightness, durationMs: DIM_PACE_MS });
    switched({ on: true, brightness });
    warnIfLost();
    changed();
  });
  const more = hasMore(first) && el('button', {
    class: 'lamp-more', 'aria-label': `Ljus och effekter för ${first.name || 'lampan'}`, onclick: () => open(light.id),
  }, el('span', { class: 'wheel' + (first.hasColor ? ' wheel-colour' : ''), 'aria-hidden': 'true' }));
  // With the slider, the buttons go beside the name: a few lamps then fit on a
  // phone's screen without scrolling.
  const node = el('section', { class: 'lamp' }, dim
    ? [el('div', { class: 'lamp-head' }, [name, power.node, more]), dim.node]
    : [el('div', { class: 'lamp-head' }, [name, more]), power.node]);

  function update(next) {
    light = next;
    const lost = next.reachable === false;
    node.classList.toggle('lit', !!next.on && !lost);
    node.classList.toggle('lost', lost);
    // The bridge only knows the last state of a lamp it has lost: mark neither.
    // While it blinks the lamp goes on and off by itself; leave the buttons be.
    if (blink.id() !== light.id) power.set(lost ? null : !!next.on);
    if (dim && typeof next.brightness === 'number') dim.set(next.brightness);
    paint();
  }
  function paint() {
    const blinking = blink.id() === light.id;
    node.classList.toggle('blinking', blinking);
    const text = blinking ? 'Blinkar' : dim && light.reachable === false ? 'Nås inte' : statusText(light);
    name.lastChild.textContent = text;
    name.lastChild.hidden = !text;
    name.setAttribute('aria-label', `${light.name || 'Lampa'}${text ? `, ${text}` : ''}. ${blinking ? 'Sluta blinka' : 'Blinka lampan'}`);
  }
  update(first);
  return { node, update, paint };
}

// --- everything else about one lamp ------------------------------------------

function lampPage(light, roomName, { blink, changed }) {
  const page = el('div', { class: 'stack lamp-page' });
  let running = null;
  let showTimer = null;
  const showPads = new Map();
  const allPads = () => page.querySelectorAll('.pad');
  const unmark = () => {
    clearTimeout(showTimer);
    running = null;
    allPads().forEach((p) => p.classList.remove('on'));
  };
  const markShow = (show, durationMs) => {
    unmark();
    running = show;
    showPads.get(show)?.classList.add('on');
    if (durationMs) showTimer = setTimeout(unmark, durationMs);
  };

  const power = powerButtons(light.name || 'Lampa', async (on) => {
    await api.setLight(light.id, { on });
    if (running) unmark(); // a native effect survives power and dimming
    changed();
  });
  // Every choice below lights the lamp, and reports what went wrong.
  const act = async (work) => {
    try {
      await work();
      power.set(true);
    } catch (err) {
      toast(err.message, true);
    }
    changed();
  };

  const lost = el('div', { class: 'card lost-note stack' });
  page.append(
    backButton(roomName),
    el('button', { class: 'lamp-title', 'aria-label': `${light.name || 'Lampa'}. Blinka lampan`, onclick: () => blink.tap(light) },
      el('h1', { text: light.name || 'Lampa' })),
    lost, power.node);

  if (typeof light.brightness === 'number') {
    const slider = el('input', {
      type: 'range', min: '1', max: '100', value: String(Math.round(light.brightness)), 'aria-label': 'Ljusstyrka',
    });
    const push = debounce((v) => act(async () => {
      await api.setLight(light.id, { on: true, brightness: v });
      if (running) unmark();
    }), 220);
    slider.addEventListener('input', () => push(Number(slider.value)));
    page.append(el('section', { class: 'part' }, [el('h2', { text: 'Ljusstyrka' }), slider]));
  }

  if (colours(light).length) {
    const row = el('div', { class: 'swatches' }, colours(light).map((c) => el('button', {
      class: 'swatch', style: `--swatch: ${c.hex}`, title: c.label, 'aria-label': c.label,
      onclick: (e) => {
        const swatch = e.currentTarget;
        act(async () => {
          await api.setLight(light.id, colourState(light, c));
          unmark();
          row.querySelectorAll('.swatch').forEach((x) => x.classList.toggle('on', x === swatch));
        });
      },
    })));
    page.append(el('section', { class: 'part' }, [el('h2', { text: light.hasColor ? 'Färg' : 'Varmt eller kallt' }), row]));
  }

  const pad = (m, onclick) => el('button', { class: 'pad', style: `--pad: ${m.c}`, 'aria-label': m.label, onclick }, [
    el('span', { class: 'pad-ic', text: m.icon }), el('span', { class: 'pad-lbl', text: m.label })]);

  if (shows(light).length) {
    const length = el('input', {
      type: 'range', min: '0', max: String(MINUTES.length - 1), step: '1', value: String(savedMinutes()),
      'aria-label': 'Hur länge specialeffekten varar',
    });
    const lengthText = el('span');
    const minutes = () => MINUTES[Number(length.value)];
    const showLength = () => {
      lengthText.textContent = minutesText(minutes());
      length.setAttribute('aria-valuetext', lengthText.textContent);
    };
    showLength();
    length.addEventListener('input', showLength);
    // Let go of the slider: remember it, and give a running show the new length.
    length.addEventListener('change', () => {
      localStorage.setItem('show-minutes', String(minutes()));
      const show = running;
      if (show) act(async () => markShow(show, (await api.startShow(light.id, show, minutes() * 60000)).durationMs));
    });
    const grid = el('div', { class: 'pads' }, shows(light).map((show) => {
      const node = pad(SHOW_META[show], async () => {
        node.disabled = true;
        if (running === show) {
          try {
            await api.stopShow(light.id);
            unmark();
          } catch (err) {
            toast(err.message, true);
          }
          changed();
        } else {
          await act(async () => markShow(show, (await api.startShow(light.id, show, minutes() * 60000)).durationMs));
        }
        node.disabled = false;
      });
      showPads.set(show, node);
      return node;
    }));
    page.append(el('section', { class: 'part' }, [
      el('h2', { text: 'Specialeffekter' }), grid,
      el('div', { class: 'row between length' }, [el('span', { class: 'dim', text: 'Varar i' }), lengthText]), length]));
  }

  if (nativeEffects(light).length > 1) {
    page.append(el('section', { class: 'part' }, [
      el('h2', { text: 'Stämning' }),
      el('div', { class: 'dim', text: 'Lyser tills du väljer något annat.' }),
      el('div', { class: 'pads' }, nativeEffects(light).map((effect) => pad(EFFECT_META[effect], (e) => {
        const chosen = e.currentTarget;
        act(async () => {
          await api.setLight(light.id, { on: true, effect });
          unmark();
          chosen.classList.add('on');
        });
      }))),
    ]));
  }

  // From the regular refresh. Sliders are left alone: a finger may be on one.
  function update(next) {
    const gone = next.reachable === false;
    power.set(gone ? null : !!next.on);
    lost.hidden = !gone;
    lost.replaceChildren(...(gone ? [
      el('strong', { text: 'Lampan nås inte' }),
      el('div', { text: 'Kontrollera att den har ström, till exempel att väggströmbrytaren är på.' }),
      next.outage && el('div', { class: 'dim', text: sinceText(next.outage) }),
    ].filter(Boolean) : []));
    if ((next.show || null) !== running) {
      if (next.show) markShow(next.show, next.showLeftMs);
      else if (running) unmark();
    }
  }
  update(light);
  return { node: page, update };
}

// --- the view: rooms, one room, one lamp -------------------------------------

// The place shown is kept in the browser history, so that the phone's own back
// gesture works: { room, lamp }.
export function effectsView(user) {
  const root = el('div', { class: user.dimmers ? 'home compact' : 'home' });
  const blink = blinker(user);
  let rooms = [];
  let here = {}; // { room, lamp }
  let pages = null; // the pager on screen, if any
  let pageAt = 0;
  let paint = null; // puts fresh data into what is on screen
  let turn = 0; // counts requests, so a slow answer never replaces a newer one

  const spinner = () => root.replaceChildren(el('div', { class: 'center-screen', style: 'min-height:200px' }, el('div', { class: 'spinner' })));
  const failed = (err) => root.replaceChildren(el('div', { class: 'card stack' }, [
    el('div', { text: err.message }), el('button', { class: 'btn', text: 'Försök igen', onclick: () => load() })]));
  const only = () => rooms.length === 1;
  const getRooms = async () => (await api.rooms()).filter((r) => r.groupedLightId);

  function go(next) {
    history.pushState({ ...history.state, home: next }, '');
    show(next);
  }
  function show(next) {
    here = next;
    blink.onChange(() => {});
    paint = null;
    pages = null;
    load();
    window.scrollTo(0, 0);
  }

  async function load(quiet = false) {
    const mine = ++turn;
    if (!quiet) spinner();
    try {
      const data = here.room ? await api.roomLights(here.room) : await getRooms();
      if (mine !== turn) return;
      if (quiet && paint) return paint(data);
      if (!here.room) drawRooms(data);
      else if (here.lamp) drawLamp(data);
      else drawRoom(data);
    } catch (err) {
      if (mine === turn && !quiet) failed(err);
    }
  }

  // The bridge often notices a dead lamp only once a command to it fails, so
  // look again a moment after each command.
  const changed = debounce(() => load(true), 1500);

  function drawRooms(list) {
    rooms = list;
    if (only()) return show({ room: list[0].id });
    if (!list.length) {
      root.replaceChildren(el('div', { class: 'card dim', text: 'Du har inga rum med styrbara lampor än.' }));
      return undefined;
    }
    const parts = new Map(list.map((room) => {
      const status = el('span', { class: 'lamp-status' });
      const power = powerButtons(room.name || 'Rum', async (on) => {
        await api.setRoom(room.id, { on });
        changed();
      });
      const node = el('section', { class: 'lamp' }, [
        el('div', { class: 'lamp-head' }, el('button', { class: 'lamp-name room-name', onclick: () => go({ room: room.id }) }, [
          el('span', { class: 'lamp-label', text: room.name || 'Rum' }), status])),
        power.node]);
      const update = (r) => {
        const reachable = (r.lights ?? 0) - (r.unreachable ?? 0);
        const known = r.lights !== undefined && reachable > 0;
        power.set(!known ? null : r.lit === 0 ? false : r.lit === reachable ? true : null);
        node.classList.toggle('lit', r.lit > 0);
        status.textContent = [
          known && r.lit > 0 && r.lit < reachable ? `${r.lit} av ${reachable} på` : '',
          r.unreachable ? `${r.unreachable} nås inte` : '',
        ].filter(Boolean).join(', ') || (r.lights === 1 ? '1 lampa' : `${r.lights ?? ''} lampor`);
      };
      update(room);
      return [room.id, { node, update }];
    }));
    root.replaceChildren(el('h1', { text: 'Hemma' }), ...sortable(parts, 'rooms'));
    paint = (fresh) => {
      rooms = fresh;
      fresh.forEach((r) => parts.get(r.id)?.update(r));
    };
    return undefined;
  }

  // The user's own lamps, which are no room: there is no whole to switch.
  const own = () => here.room === 'own';
  const roomName = () => rooms.find((r) => r.id === here.room)?.name || 'Rummet';

  function drawRoom(lights) {
    const all = powerButtons('Alla lampor i rummet', async (on) => {
      await api.setRoom(here.room, { on });
      tiles.forEach((t) => t.update({ ...t.light, on, show: null }));
      changed();
    });
    const tiles = new Map(lights.map((l) => {
      const entry = { light: l };
      const tile = lampTile(l, {
        blink, changed, dimmers: user.dimmers,
        open: (id) => go({ ...here, lamp: id }),
        switched: (state) => {
          entry.update({ ...entry.light, ...state, show: null });
          whole([...tiles.values()].map((t) => t.light));
        },
      });
      Object.assign(entry, { node: tile.node, paint: tile.paint });
      entry.update = (next) => { entry.light = next; tile.update(next); };
      return [l.id, entry];
    }));
    const whole = (list) => {
      const near = list.filter((l) => l.reachable !== false);
      const lit = near.filter((l) => l.on).length;
      all.set(!near.length ? null : lit === 0 ? false : lit === near.length ? true : null);
    };
    blink.onChange(() => tiles.forEach((t) => t.paint()));
    whole(lights);
    const list = lights.length ? sortable(tiles, here.room) : [];
    pages = user.dimmers && lights.length > PER_PAGE ? pager(list[0], (n) => { pageAt = n; }) : null;
    // Sorting shows all lamps in one list; the page may have changed after it.
    if (pages) list[1].addEventListener('click', () => pages?.mark());
    root.replaceChildren(...[
      !only() && backButton('Alla rum'),
      !(user.dimmers && only()) && el('h1', { text: roomName() }),
      !own() && lights.length > 1 && el('div', { class: 'whole' }, [el('span', { text: 'Hela rummet' }), all.node]),
      ...(lights.length
        ? list
        : [el('div', { class: 'card dim', text: own() ? 'Inga lampor här just nu.' : 'Inga styrbara lampor i rummet.' })]),
      pages?.node,
    ].filter(Boolean));
    pages?.go(pageAt, 'instant');
    pages?.mark();
    paint = (fresh) => {
      // Their lamps were changed by an admin: draw the view again.
      if (own() && (fresh.length !== tiles.size || fresh.some((l) => tiles.get(l.id)?.light.name !== l.name))) return drawRoom(fresh);
      fresh.forEach((l) => tiles.get(l.id)?.update(l));
      whole(fresh);
      return undefined;
    };
  }

  function drawLamp(lights) {
    const light = lights.find((l) => l.id === here.lamp);
    if (!light) return show({ room: here.room });
    const page = lampPage(light, roomName(), { blink, changed });
    root.replaceChildren(page.node);
    paint = (fresh) => {
      const next = fresh.find((l) => l.id === here.lamp);
      if (next) page.update(next);
    };
    return undefined;
  }

  // Listeners and the timer live as long as the view is on the page.
  const alive = (fn) => (e) => (root.isConnected ? fn(e) : stop());
  const onBack = alive(() => show(history.state?.home || {}));
  const onShown = alive(() => { if (!document.hidden) load(true); });
  const timer = setInterval(alive(() => { if (!document.hidden) load(true); }), REFRESH_MS);
  // The list of lamps scrolls by itself; this is for a swipe below or above it.
  let swipe = null;
  const onTouch = alive((e) => {
    const outside = pages && e.touches.length === 1 && !e.target.closest('.lamps');
    swipe = outside ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null;
  });
  const onTouchEnd = alive((e) => {
    if (!swipe || !pages) return;
    const dx = e.changedTouches[0].clientX - swipe.x;
    const dy = e.changedTouches[0].clientY - swipe.y;
    swipe = null;
    if (Math.abs(dx) > 40 && Math.abs(dx) > 2 * Math.abs(dy)) pages.go(pages.now() + (dx < 0 ? 1 : -1));
  });
  function stop() {
    clearInterval(timer);
    document.removeEventListener('touchstart', onTouch);
    document.removeEventListener('touchend', onTouchEnd);
    removeEventListener('popstate', onBack);
    document.removeEventListener('visibilitychange', onShown);
  }
  addEventListener('popstate', onBack);
  document.addEventListener('visibilitychange', onShown);
  document.addEventListener('touchstart', onTouch, { passive: true });
  document.addEventListener('touchend', onTouchEnd);

  history.replaceState({ ...history.state, home: {} }, '');
  // Once the view is in the page: `alive` depends on it.
  queueMicrotask(async () => {
    spinner();
    show({});
  });
  return root;
}
