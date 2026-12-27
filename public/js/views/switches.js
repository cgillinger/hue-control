import { el, toast } from '../dom.js';
import { api } from '../api.js';

const TYPES = [
  ['toggle', 'Av/på'], ['on', 'Tänd'], ['off', 'Släck'], ['scene', 'Scen'], ['none', 'Gör ingenting'],
];

// --- the picture ------------------------------------------------------------

// Modelled on the real switch: the whole white plate is button 1, with three
// round, slightly dished buttons in it.
const TAP_BUTTONS = [
  { n: 1, x: 120, y: 122, r: 108, dots: [[0, -34]] },
  { n: 2, x: 59, y: 132, r: 30, dots: [[0, -3], [0, 3]] },
  { n: 3, x: 120, y: 187, r: 30, dots: [[-2.5, -3], [-2.5, 3], [2.5, 0]] },
  { n: 4, x: 181, y: 132, r: 30, dots: [[-3, -3], [3, -3], [-3, 3], [3, 3]] },
];

// Static markup only; names from the bridge are added as attributes afterwards.
function tapSvg() {
  const buttons = TAP_BUTTONS.map(({ n, x, y, r, dots }) => {
    const circle = (cls, extra = '') => `<circle class="${cls}" cx="${x}" cy="${y}" r="${r}" ${extra}/>`;
    return `<g class="tap-btn" data-n="${n}">
      ${circle('tap-face', `fill="url(#${n === 1 ? 'tap-plate' : 'tap-dish'})"`)}
      ${n === 1 ? '' : circle('tap-rim', 'stroke="url(#tap-edge)"')}
      ${circle('tap-tint')}
      ${dots.map(([dx, dy]) => `<circle class="dot-mark" cx="${x + dx}" cy="${y + dy}" r="1.9"/>`).join('')}
    </g>`;
  });
  return `<svg class="tap-pic" viewBox="0 0 240 240">
    <defs>
      <linearGradient id="tap-plate" x1="0.3" y1="0" x2="0.7" y2="1">
        <stop offset="0" stop-color="#f4f2f0"/><stop offset="1" stop-color="#d3cfcc"/></linearGradient>
      <linearGradient id="tap-dish" x1="0.15" y1="0.1" x2="0.85" y2="0.9">
        <stop offset="0" stop-color="#c9c5c2"/><stop offset="1" stop-color="#efedeb"/></linearGradient>
      <linearGradient id="tap-edge" x1="0.15" y1="0.1" x2="0.85" y2="0.9">
        <stop offset="0" stop-color="#55504d"/><stop offset="0.6" stop-color="#a39e9a"/>
        <stop offset="1" stop-color="#ffffff"/></linearGradient>
      <linearGradient id="tap-base" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#9c9b9b"/><stop offset="1" stop-color="#6f6d6d"/></linearGradient>
    </defs>
    <circle cx="120" cy="118" r="113" fill="url(#tap-base)"/>
    <circle cx="120" cy="121" r="109.5" fill="#2b2928"/>
    ${buttons.join('')}
  </svg>`;
}

function tapPicture(sw, selected, onPick) {
  const holder = el('div', { html: tapSvg() });
  holder.querySelectorAll('.tap-btn').forEach((g) => {
    const n = Number(g.dataset.n);
    g.setAttribute('role', 'button');
    g.setAttribute('tabindex', '0');
    g.setAttribute('aria-label', `Knapp ${n}: ${sw.buttons[n - 1].label}`);
    g.setAttribute('aria-pressed', String(n === selected));
    g.classList.toggle('on', n === selected);
    g.addEventListener('click', () => onPick(n));
    g.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      onPick(n);
    });
  });
  return holder;
}

// --- the editor -------------------------------------------------------------

const chip = (text, on, onclick, hint) =>
  el('button', { type: 'button', class: 'chip' + (on ? ' on' : ''), 'aria-pressed': String(on), onclick },
    [text, hint && el('small', { text: hint })]);

const field = (title, chips) =>
  el('div', { class: 'field' }, [el('label', { text: title }), el('div', { class: 'wrap' }, chips)]);

const lampCount = (n) => `${n} ${n === 1 ? 'lampa' : 'lampor'}`;

// What the server would see; used to tell whether anything changed.
function normalize({ type, groupId, sceneId }) {
  if (type === 'none') return { type };
  const scene = (type === 'scene' || type === 'toggle') && sceneId;
  return { type, groupId, ...(scene && { sceneId }) };
}

function buttonEditor(sw, button, groups, { save, cancel }) {
  const current = button.action;
  const custom = current.type === 'custom';
  const draft = custom ? {} : { ...current };
  const root = el('div', { class: 'stack' });

  const complete = () =>
    draft.type === 'none' || (draft.type && draft.groupId && (draft.type !== 'scene' || draft.sceneId));
  const changed = () =>
    custom || JSON.stringify(normalize(draft)) !== JSON.stringify(normalize(current));

  function sceneChips(group, optional) {
    const names = group.scenes.map((s) => s.name);
    const chips = group.scenes.map((s) => chip(
      s.name,
      draft.sceneId === s.id,
      () => { draft.sceneId = s.id; draw(); },
      // Two scenes can share a name; the lamps tell them apart.
      names.indexOf(s.name) !== names.lastIndexOf(s.name) ? lampCount(s.lights.length) : null
    ));
    if (optional) {
      chips.unshift(chip('Senaste läget', !draft.sceneId, () => { delete draft.sceneId; draw(); }));
    }
    return chips;
  }

  function draw() {
    const group = groups.find((g) => g.id === draft.groupId);
    const scene = group?.scenes.find((s) => s.id === draft.sceneId);
    const types = TYPES.filter(([id]) => id !== 'scene' || draft.groupId !== '0');
    const useScene = group && (draft.type === 'scene' || draft.type === 'toggle') && group.id !== '0';

    const ok = el('button', { class: 'btn btn-primary', text: 'Spara' });
    ok.disabled = !(complete() && changed());
    ok.addEventListener('click', () => {
      ok.disabled = true;
      save({ action: normalize(draft), ...(custom && { replaceCustom: true }) });
    });

    root.replaceChildren(...[
      el('div', { class: 'eyebrow', text: `Knapp ${button.n}` }),
      custom && el('div', { class: 'card warn', text:
        'Knappen har en egen inställning, gjord i en annan app. Om du sparar ersätts den.' }),
      draft.type !== 'none' && field('Var', groups.map((g) => chip(g.name, draft.groupId === g.id, () => {
        if (draft.groupId !== g.id) delete draft.sceneId;
        draft.groupId = g.id;
        if (g.id === '0' && draft.type === 'scene') delete draft.type;
        draw();
      }))),
      field('Vad', types.map(([id, text]) => chip(text, draft.type === id, () => {
        draft.type = id;
        draw();
      }))),
      draft.type === 'toggle' && el('div', { class: 'dim', text:
        'Första trycket tänder, nästa släcker. Är någon lampa redan tänd släcker första trycket.' }),
      useScene && (group.scenes.length
        ? field(draft.type === 'toggle' ? 'Tänd med' : 'Scen', sceneChips(group, draft.type === 'toggle'))
        : draft.type === 'scene' && el('div', { class: 'dim', text: 'Det finns inga scener för det här rummet.' })),
      useScene && scene && el('div', { class: 'dim' }, [
        el('div', { text: `Lampor: ${scene.lights.join(', ')}` }),
        scene.lights.length < group.lights.length &&
          el('div', { text: `Styr bara ${scene.lights.length} av ${lampCount(group.lights.length)}` }),
      ]),
      draft.type !== 'none' && draft.groupId === '0' && el('div', { class: 'dim', text:
        'Hela huset omfattar även smarta uttag.' }),
      el('div', { class: 'row' }, [
        el('button', { class: 'btn btn-ghost', text: 'Avbryt', onclick: cancel }),
        ok,
      ]),
    ].filter(Boolean));
  }

  draw();
  return root;
}

// --- the card ---------------------------------------------------------------

function switchCard(sw, groups, run) {
  const card = el('div', { class: 'card stack' });
  const locked = sw.managedElsewhere;
  let selected = null;
  let renaming = false;

  const pick = (n) => {
    if (locked) return;
    selected = n;
    draw();
    card.querySelector(`.tap-btn[data-n="${n}"]`).focus({ preventScroll: true });
  };

  function header() {
    if (!renaming) {
      return el('div', { class: 'row between' }, [
        el('h3', { text: sw.name }),
        !locked && el('button', {
          class: 'icon-btn', text: '✎', title: 'Byt namn', 'aria-label': `Byt namn på ${sw.name}`,
          onclick: () => { renaming = true; draw(); card.querySelector('input').focus(); },
        }),
      ]);
    }
    const input = el('input', { class: 'input', maxlength: '32', value: sw.name, 'aria-label': 'Namn' });
    const form = el('form', { class: 'row' }, [
      input,
      el('button', { class: 'btn btn-sm btn-primary', text: 'Spara' }),
      el('button', {
        type: 'button', class: 'btn btn-sm btn-ghost', text: 'Avbryt',
        onclick: () => { renaming = false; draw(); },
      }),
    ]);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const name = input.value.trim();
      if (!name) return toast('Strömbrytaren behöver ett namn', true);
      run(() => api.renameSwitch(sw.id, name), 'Namnet sparat');
    });
    return form;
  }

  function draw() {
    card.replaceChildren(...[
      header(),
      locked && el('div', { class: 'dim', text:
        'Styrs av en automation i Hue-appen och kan därför bara visas här. Ta bort automationen där för att ändra.' }),
      tapPicture(sw, selected, pick),
      el('div', {}, sw.buttons.map((b) => el('button', {
        class: 'tap-line' + (b.n === selected ? ' on' : ''),
        text: `${b.n} · ${b.label}`,
        disabled: locked,
        onclick: () => pick(b.n),
      }))),
      selected && buttonEditor(sw, sw.buttons[selected - 1], groups, {
        save: (body) => run(
          () => api.setButton(sw.id, selected, { revision: sw.revision, ...body }), 'Knappen sparad'),
        cancel: () => { selected = null; draw(); },
      }),
      sw.canRestore && !locked && el('button', {
        class: 'btn btn-sm btn-ghost', text: 'Ångra senaste ändringen',
        onclick: () => {
          if (!confirm(`Ångra senaste ändringen av "${sw.name}"?`)) return;
          run(() => api.restoreSwitch(sw.id, sw.revision), 'Ändringen ångrad');
        },
      }),
    ].filter(Boolean));
  }

  draw();
  return card;
}

export function switchesView() {
  const list = el('div', { class: 'card-grid' });
  const root = el('div', { class: 'stack' }, [
    el('div', {}, [el('div', { class: 'eyebrow', text: 'Välj vad knapparna gör' }), el('h1', { text: 'Strömbrytare' })]),
    list,
  ]);
  let busy = false;

  function show({ switches, groups }) {
    if (!switches.length) {
      list.replaceChildren(el('div', { class: 'card dim', text: 'Hittar inga Hue Tap-strömbrytare på bryggan.' }));
      return;
    }
    list.replaceChildren(...switches.map((sw) => switchCard(sw, groups, run)));
  }

  async function refresh() {
    list.replaceChildren(el('div', { class: 'center-screen', style: 'min-height:160px' }, el('div', { class: 'spinner' })));
    try {
      show(await api.switches());
    } catch (e) {
      list.replaceChildren(el('div', { class: 'card', text: e.message }));
    }
  }

  // Every write answers with the fresh state; after a failure we fetch it.
  async function run(write, done) {
    if (busy) return;
    busy = true;
    try {
      show(await write());
      toast(done);
    } catch (e) {
      toast(e.code === 'CHANGED'
        ? 'Strömbrytaren har ändrats på annat håll. Visar det aktuella läget.'
        : e.message, true);
      await refresh();
    } finally {
      busy = false;
    }
  }

  refresh();
  return root;
}
