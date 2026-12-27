import { el, toast, debounce } from '../dom.js';
import { api } from '../api.js';
import { findButton, sinceText } from './lamps.js';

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

const lostBadge = (text) => el('span', { class: 'tag tag-lost', text: `⚠ ${text}` });

// `sent` is called after every command, `recheck` asks the bridge again now.
function lightCard(light, { sent, recheck }) {
  const lost = light.reachable === false;
  const card = el('div', { class: 'card stack light' + (lost ? ' lost' : '') });
  // The bridge only knows the last state of a lamp it has lost, so say that.
  const label = (on) => (lost ? 'Senast ' : '') + (on ? (lost ? 'på' : 'På') : (lost ? 'av' : 'Av'));

  const power = el('button', {
    class: 'btn btn-sm' + (light.on ? ' btn-primary' : ''),
    text: label(light.on),
    'aria-pressed': String(!!light.on),
  });
  power.addEventListener('click', async () => {
    const next = !power.classList.contains('btn-primary');
    try {
      await api.setLight(light.id, { on: next });
      power.classList.toggle('btn-primary', next);
      power.textContent = label(next);
      power.setAttribute('aria-pressed', String(next));
      if (lost) toast('Bryggan når inte lampan, så den kanske inte reagerar', true);
    } catch (e) {
      toast(e.message, true);
    }
    sent();
  });

  card.append(el('div', { class: 'row between' }, [
    el('h3', { text: light.name || 'Lampa' }),
    el('div', { class: 'row', style: 'gap:8px' }, [findButton(light, sent), power]),
  ]));
  if (lost) {
    card.append(el('div', { class: 'lost-note stack' }, [
      lostBadge('Nås inte'),
      el('div', { text: 'Lampan svarar inte. Kontrollera att den har ström, till exempel att väggströmbrytaren är på.' }),
      light.outage && el('div', { class: 'dim', text: sinceText(light.outage) }),
      el('button', { class: 'btn btn-sm', text: 'Kontrollera igen', onclick: (e) => {
        e.currentTarget.disabled = true;
        recheck();
      } }),
    ]));
  }

  if (typeof light.brightness === 'number') {
    const slider = el('input', {
      type: 'range', min: '1', max: '100', value: String(Math.round(light.brightness)),
      'aria-label': `Ljusstyrka ${light.name || ''}`,
    });
    const push = debounce((v) => {
      api.setLight(light.id, { on: true, brightness: v }).catch((e) => toast(e.message, true)).then(sent);
    }, 220);
    slider.addEventListener('input', () => push(Number(slider.value)));
    card.append(slider);
  }

  const effects = (light.effects || []).filter((e) => EFFECT_META[e]);
  if (effects.length > 1) {
    const grid = el('div', { class: 'pads' });
    for (const eff of effects) {
      const m = EFFECT_META[eff];
      const pad = el('button', { class: 'pad', style: `--pad: ${m.c}`, 'aria-label': m.label }, [
        el('span', { class: 'pad-ic', text: m.icon }),
        el('span', { class: 'pad-lbl', text: m.label }),
      ]);
      pad.addEventListener('click', async () => {
        grid.querySelectorAll('.pad').forEach((p) => p.classList.remove('on'));
        pad.classList.add('on');
        try { await api.setLight(light.id, { on: true, effect: eff }); }
        catch (e) { toast(e.message, true); }
        sent();
      });
      grid.append(pad);
    }
    card.append(el('div', { class: 'eyebrow', text: 'Effekter' }), grid);
  }

  return card;
}

export function effectsView() {
  const grid = el('div', { class: 'card-grid' });
  const detail = el('div', { class: 'stack' });
  const root = el('div', { class: 'stack' }, [
    el('div', {}, [
      el('div', { class: 'eyebrow', text: 'Välj ett rum' }),
      el('h1', { text: 'Ljuset hemma' }),
    ]),
    grid,
    detail,
  ]);

  let openId = null;

  async function openRoom(room, card) {
    openId = room.id;
    grid.querySelectorAll('.room-card').forEach((c) => c.classList.toggle('active', c === card));
    detail.replaceChildren(
      el('div', { class: 'subhead' }, [el('h2', { text: room.name || 'Rum' }), el('span', { class: 'eyebrow', text: 'Lampor' })]),
      el('div', { class: 'center-screen', style: 'min-height:120px' }, el('div', { class: 'spinner' }))
    );
    detail.scrollIntoView({ behavior: 'smooth', block: 'start' });
    try {
      const lights = await api.roomLights(room.id);
      const cards = new Map();
      card.showReach(lights);

      // The bridge often notices a dead lamp only once a command to it fails,
      // so look again after each one. Only cards whose contact changed (or all,
      // when asked for) are redrawn, to leave a slider in use alone.
      const check = async (all) => {
        if (openId !== room.id || !detail.isConnected) return;
        try {
          const now = await api.roomLights(room.id);
          if (openId !== room.id) return;
          card.showReach(now);
          for (const l of now) {
            const old = cards.get(l.id);
            if (!old || (!all && old.reachable === l.reachable)) continue;
            draw(l, old.node);
          }
          if (all) toast(now.some((l) => l.reachable === false) ? 'Alla lampor nås inte än' : 'Alla lampor nås');
        } catch (e) {
          toast(e.message, true);
          if (all) for (const c of cards.values()) c.node.querySelectorAll('button').forEach((b) => (b.disabled = false));
        }
      };
      const hooks = { sent: debounce(() => check(false), 2500), recheck: () => check(true) };
      function draw(l, replace) {
        const node = lightCard(l, hooks);
        cards.set(l.id, { node, reachable: l.reachable });
        replace?.replaceWith(node);
        return node;
      }

      const body = lights.length
        ? el('div', { class: 'card-grid' }, lights.map((l) => draw(l)))
        : el('div', { class: 'card dim', text: 'Inga styrbara lampor i rummet.' });
      detail.replaceChildren(
        el('div', { class: 'subhead' }, [el('h2', { text: room.name || 'Rum' }), el('span', { class: 'eyebrow', text: `${lights.length} lampor` })]),
        body
      );
    } catch (e) {
      detail.replaceChildren(el('div', { class: 'card', text: e.message }));
    }
  }

  function roomCard(room) {
    const card = el('div', { class: 'card room-card stack' });
    const on = el('button', { class: 'btn btn-sm btn-primary', text: 'Tänd' });
    const off = el('button', { class: 'btn btn-sm', text: 'Släck' });
    const quick = (state, btn) => async (e) => {
      e.stopPropagation();
      btn.disabled = true;
      try { await api.setRoom(room.id, state); }
      catch (err) { toast(err.message, true); }
      finally { btn.disabled = false; }
    };
    on.addEventListener('click', quick({ on: true }, on));
    off.addEventListener('click', quick({ on: false }, off));

    const reach = el('div');
    const showReach = (lost, total) => {
      reach.replaceChildren(...(lost ? [lostBadge(lost === total
        ? (total === 1 ? 'Lampan nås inte' : 'Ingen lampa nås')
        : `${lost} av ${total} lampor nås inte`)] : []));
      reach.hidden = !lost;
    };
    showReach(room.unreachable, room.lights);
    card.showReach = (lights) => showReach(lights.filter((l) => l.reachable === false).length, lights.length);

    card.append(
      el('h3', { text: room.name || 'Rum' }),
      reach,
      el('div', { class: 'room-meta dim', text: 'Visa lamporna ›' }),
      el('div', { class: 'room-actions' }, [on, off])
    );
    card.addEventListener('click', () => openRoom(room, card));
    if (room.id === openId) card.classList.add('active');
    return card;
  }

  (async () => {
    grid.replaceChildren(el('div', { class: 'center-screen', style: 'min-height:140px' }, el('div', { class: 'spinner' })));
    try {
      const rooms = (await api.rooms()).filter((r) => r.groupedLightId);
      if (!rooms.length) {
        grid.replaceChildren(el('div', { class: 'card dim', text: 'Du har inga rum med styrbara lampor än.' }));
        return;
      }
      grid.replaceChildren(...rooms.map(roomCard));
    } catch (e) {
      grid.replaceChildren(el('div', { class: 'card', text: e.message }));
    }
  })();

  return root;
}
