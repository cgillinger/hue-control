import { el, toast } from '../dom.js';
import { api } from '../api.js';
import { lampsCard } from './lamps.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function statusCard(status, onPair) {
  if (!status.paired) {
    return el('div', { class: 'card stack' }, [
      el('div', { class: 'eyebrow', text: 'Brygga' }),
      el('h3', { text: 'Ingen brygga ihopparad' }),
      el('div', { class: 'dim', text: 'Tryck på den runda knappen på Hue-bryggan och starta parningen inom 30 sekunder.' }),
      onPair,
    ]);
  }
  const dot = el('span', { class: 'dot' + (status.reachable ? ' ok' : ' bad') });
  return el('div', { class: 'card stack' }, [
    el('div', { class: 'eyebrow', text: 'Brygga' }),
    el('div', { class: 'row between' }, [
      el('h3', { text: status.reachable ? 'Ansluten' : 'Nås inte just nu' }), dot,
    ]),
    el('div', { class: 'kv' }, [
      el('span', { class: 'dim', text: 'IP' }), el('span', { class: 'mono', text: status.ip || '–' }),
      el('span', { class: 'dim', text: 'Bridge-id' }), el('span', { class: 'mono', text: status.bridgeid || '–' }),
    ]),
  ]);
}

function pairButton(onDone) {
  const btn = el('button', { class: 'btn btn-primary', text: 'Para brygga' });
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    btn.textContent = 'Tryck på knappen på bryggan …';
    // Poll the link-button pairing for ~40s.
    for (let i = 0; i < 20; i++) {
      try {
        await api.pair();
        toast('Bryggan ihopparad!');
        onDone();
        return;
      } catch (e) {
        if (e.code !== 'LINK_BUTTON') {
          toast(e.message, true);
          break;
        }
      }
      await wait(2000);
    }
    btn.disabled = false;
    btn.textContent = 'Para brygga';
  });
  return btn;
}

function behaviorRow(b, onChange) {
  const sw = el('button', { class: 'switch' + (b.enabled ? ' on' : ''), role: 'switch', 'aria-label': 'Av/på' },
    el('span', { class: 'knob' }));
  sw.addEventListener('click', async () => {
    const next = !b.enabled;
    try { await api.setBehavior(b.id, next); b.enabled = next; sw.classList.toggle('on', next); onChange(); }
    catch (e) { toast(e.message, true); }
  });
  return el('div', { class: 'row between line-item' }, [
    el('div', { class: 'row', style: 'gap:8px' }, [
      el('span', { text: b.name }),
      el('span', { class: 'tag' + (b.deviceTriggered ? '' : ' tag-time'), text: b.deviceTriggered ? 'Knapp/sensor' : 'Tidsstyrd' }),
    ]),
    sw,
  ]);
}

export function bridgeView() {
  const root = el('div', { class: 'stack' }, [
    el('div', {}, [el('div', { class: 'eyebrow', text: 'Inställningar' }), el('h1', { text: 'Brygga' })]),
  ]);
  const slot = el('div', { class: 'stack' });
  root.append(slot);

  async function refresh() {
    slot.replaceChildren(el('div', { class: 'center-screen', style: 'min-height:160px' }, el('div', { class: 'spinner' })));
    try {
      const status = await api.status();
      const parts = [statusCard(status, status.paired ? null : pairButton(refresh))];

      if (status.paired) {
        parts.push(lampsCard());
        // Bridge routines
        try {
          const behaviors = await api.behaviors();
          const box = el('div', { class: 'card stack' }, [
            el('div', { class: 'eyebrow', text: `Rutiner på bryggan (${behaviors.length})` }),
            el('div', { class: 'dim', text: 'Tidsstyrda rutiner kan krocka med dina väckningar. Knapp/sensor-rutiner gör det inte.' }),
            ...behaviors.map((b) => behaviorRow(b, () => {})),
          ]);
          parts.push(box);
        } catch { /* unreachable */ }

        // Paused overrides
        try {
          const overrides = await api.overrides();
          if (overrides.length) {
            parts.push(el('div', { class: 'card stack warn' }, [
              el('div', { class: 'eyebrow', text: 'Pausade av appen' }),
              ...overrides.map((o) => {
                const restore = el('button', { class: 'btn btn-sm btn-ghost', text: 'Återställ' });
                restore.addEventListener('click', async () => {
                  try { await api.restoreOverride(o.id); toast(`${o.name} återställd`); refresh(); }
                  catch (e) { toast(e.message, true); }
                });
                return el('div', { class: 'row between line-item' }, [el('span', { text: o.name }), restore]);
              }),
            ]));
          }
        } catch { /* ignore */ }
      }
      slot.replaceChildren(...parts);
    } catch (e) {
      slot.replaceChildren(el('div', { class: 'card', text: e.message }));
    }
  }

  refresh();
  return root;
}
