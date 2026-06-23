import { el, toast, debounce } from '../dom.js';
import { api } from '../api.js';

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

function lightCard(light) {
  const card = el('div', { class: 'card stack light' });

  const power = el('button', {
    class: 'btn btn-sm' + (light.on ? ' btn-primary' : ''),
    text: light.on ? 'På' : 'Av',
  });
  power.addEventListener('click', async () => {
    const next = !power.classList.contains('btn-primary');
    try {
      await api.setLight(light.id, { on: next });
      power.classList.toggle('btn-primary', next);
      power.textContent = next ? 'På' : 'Av';
    } catch (e) {
      toast(e.message, true);
    }
  });

  card.append(el('div', { class: 'row between' }, [
    el('h3', { text: light.name || 'Lampa' }),
    power,
  ]));

  // Brightness (only for dimmable lights)
  if (typeof light.brightness === 'number') {
    const slider = el('input', {
      type: 'range', min: '1', max: '100', value: String(Math.round(light.brightness)),
      'aria-label': `Ljusstyrka ${light.name || ''}`,
    });
    const push = debounce((v) => {
      api.setLight(light.id, { on: true, brightness: v }).catch((e) => toast(e.message, true));
    }, 220);
    slider.addEventListener('input', () => push(Number(slider.value)));
    card.append(slider);
  }

  // Effect pads (only the effects this lamp actually supports)
  const effects = (light.effects || []).filter((e) => EFFECT_META[e]);
  if (effects.length > 1) {
    const grid = el('div', { class: 'pads' });
    for (const eff of effects) {
      const m = EFFECT_META[eff];
      const pad = el('button', {
        class: 'pad', style: `--pad: ${m.c}`, 'aria-label': m.label,
      }, [
        el('span', { class: 'pad-ic', text: m.icon }),
        el('span', { class: 'pad-lbl', text: m.label }),
      ]);
      pad.addEventListener('click', async () => {
        grid.querySelectorAll('.pad').forEach((p) => p.classList.remove('on'));
        pad.classList.add('on');
        try {
          await api.setLight(light.id, { on: true, effect: eff });
        } catch (e) {
          toast(e.message, true);
        }
      });
      grid.append(pad);
    }
    card.append(el('div', { class: 'eyebrow', text: 'Effekter' }), grid);
  }

  return card;
}

export function effectsView() {
  const chips = el('div', { class: 'chips' });
  const body = el('div', { class: 'stack' });
  const root = el('div', { class: 'stack' }, [
    el('div', {}, [
      el('div', { class: 'eyebrow', text: 'Lek med ljuset' }),
      el('h1', { text: 'Effekter' }),
    ]),
    chips,
    body,
  ]);

  async function loadRoom(roomId) {
    body.replaceChildren(el('div', { class: 'center-screen', style: 'min-height:200px' },
      el('div', { class: 'spinner' })));
    try {
      const lights = await api.roomLights(roomId);
      if (!lights.length) {
        body.replaceChildren(el('div', { class: 'card dim', text: 'Inga styrbara lampor i rummet än.' }));
        return;
      }
      body.replaceChildren(...lights.map(lightCard));
    } catch (e) {
      body.replaceChildren(el('div', { class: 'card', text: e.message }));
    }
  }

  (async () => {
    try {
      const rooms = await api.rooms();
      if (!rooms.length) {
        chips.replaceChildren();
        body.replaceChildren(el('div', { class: 'card dim', text: 'Du har inga rum kopplade till dig än.' }));
        return;
      }
      rooms.forEach((room, i) => {
        const chip = el('button', { class: 'chip' + (i === 0 ? ' on' : ''), text: room.name || 'Rum' });
        chip.addEventListener('click', () => {
          chips.querySelectorAll('.chip').forEach((c) => c.classList.remove('on'));
          chip.classList.add('on');
          loadRoom(room.id);
        });
        chips.append(chip);
      });
      loadRoom(rooms[0].id);
    } catch (e) {
      body.replaceChildren(el('div', { class: 'card', text: e.message }));
    }
  })();

  return root;
}
