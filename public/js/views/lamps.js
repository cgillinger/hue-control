import { el, toast } from '../dom.js';
import { api } from '../api.js';

const DAY = { day: 'numeric', month: 'short', year: 'numeric' };
const dateText = (t) => new Date(t).toLocaleDateString('sv-SE', DAY);
const timeText = (t) => new Date(t).toLocaleString('sv-SE', { ...DAY, hour: '2-digit', minute: '2-digit' });

// The app looks every five minutes. A longer gap before the loss was noticed
// means we only know the lamp was fine at one time and gone at another.
const GAP_MS = 15 * 60 * 1000;
export function sinceText({ lastSeen, lostAt }) {
  if (lastSeen && lostAt - lastSeen <= GAP_MS) return `Nås inte sedan ${timeText(lostAt)}`;
  if (lastSeen) return `Hade kontakt ${dateText(lastSeen)}, borta senast ${dateText(lostAt)}`;
  return `Borta sedan ${dateText(lostAt)} eller tidigare`;
}

function historyList(h) {
  const line = (text) => el('div', { class: 'history-line', text });
  const recent = h.recent.map((o) => line(o.backAt
    ? `${sinceText(o).replace('Nås inte sedan', 'Borta från')}, tillbaka ${timeText(o.backAt)}`
    : `${sinceText(o)}. Fortfarande borta`));
  const days = h.days.map((d) => {
    const span = d.from === d.to ? dateText(`${d.from}T12:00`) : `${dateText(`${d.from}T12:00`)} – ${dateText(`${d.to}T12:00`)}`;
    return line(`${span}: borta ${d.whole ? 'hela dygnet' : 'en del av dygnet'}`);
  });
  return el('div', { class: 'dim history' }, [
    ...(recent.length || days.length ? [...recent, ...days] : [line('Inga avbrott har noterats.')]),
    el('div', { class: 'history-note', text:
      `Klockslag sparas i ${h.detailDays} dagar, därefter bara dagar. Efter ${h.keepYears} år raderas de.` }),
  ]);
}

// Blinks a lamp until it has been found, or the time runs out.
// light: { id, name, plug, reachable }
export function findButton(light, after = () => {}) {
  const btn = el('button', { class: 'btn btn-sm btn-ghost', text: 'Hitta', title: 'Blinka lampan' });
  let timer = null;
  const reset = () => {
    clearTimeout(timer);
    timer = null;
    btn.textContent = 'Hitta';
    btn.classList.remove('blinking');
  };
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    try {
      if (timer) {
        reset();
        await api.stopFinding(light.id);
      } else {
        if (light.plug && !confirm(
          `"${light.name}" är ett smart uttag. Det som är inkopplat slås av och på några gånger. Fortsätta?`)) return;
        const { durationMs } = await api.findLight(light.id);
        btn.textContent = 'Sluta blinka';
        btn.classList.add('blinking');
        timer = setTimeout(reset, durationMs);
        if (light.reachable === false) toast('Bryggan når inte lampan, så den kanske inte blinkar', true);
      }
    } catch (e) {
      toast(e.message, true);
    } finally {
      btn.disabled = false;
      after();
    }
  });
  return btn;
}

function addForm(rooms, onAdded) {
  const serial = el('input', { class: 'input mono', placeholder: 'T.ex. A1B2C3', maxlength: '8',
    autocapitalize: 'characters', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Serienummer' });
  const name = el('input', { class: 'input', placeholder: 'T.ex. Fönsterlampan', maxlength: '32', 'aria-label': 'Namn' });
  const room = el('select', { class: 'input', 'aria-label': 'Rum' }, [
    el('option', { value: '' }, 'Inget rum'),
    ...rooms.map((r) => el('option', { value: r.id }, r.name || 'Rum')),
  ]);
  const submit = el('button', { class: 'btn btn-primary', text: 'Sök och lägg till' });
  const note = el('div', { class: 'dim', role: 'status' });

  const searching = (on) => {
    submit.disabled = on;
    submit.textContent = on ? 'Söker …' : 'Sök och lägg till';
  };

  // The search goes on in the server even if this page is closed.
  async function follow() {
    searching(true);
    for (;;) {
      if (!form.isConnected) return;
      const s = await api.lampSearch().catch(() => ({ state: 'searching' }));
      if (!s) break;
      if (s.state !== 'searching') {
        note.textContent = s.message;
        toast(s.message, s.state !== 'added');
        if (s.state === 'added') onAdded(s.message);
        break;
      }
      note.textContent = `Söker efter ${s.serial || 'lampan'}. Det kan ta ett par minuter. Låt lampan vara tänd.`;
      await new Promise((r) => setTimeout(r, 2000));
    }
    searching(false);
  }

  const form = el('form', { class: 'stack form' }, [
    el('div', { class: 'dim', text:
      'Sätt i lampan och tänd den. Serienumret är de sex första tecknen efter "Serial No." på lampan.' }),
    el('div', { class: 'grid2' }, [
      el('div', { class: 'field' }, [el('label', { text: 'Serienummer' }), serial]),
      el('div', { class: 'field' }, [el('label', { text: 'Rum' }), room]),
    ]),
    el('div', { class: 'field' }, [el('label', { text: 'Namn' }), name]),
    submit,
    note,
  ]);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    searching(true);
    note.textContent = '';
    try {
      await api.addLamp({ serial: serial.value, name: name.value, roomId: room.value || undefined });
      await follow();
    } catch (err) {
      note.textContent = err.message;
      toast(err.message, true);
      searching(false);
    }
  });
  return { form, follow };
}

function lampRow(lamp, onRemoved) {
  const remove = el('button', { class: 'btn btn-sm btn-ghost', text: 'Ta bort' });
  remove.addEventListener('click', async () => {
    const lines = [`Ta bort "${lamp.name}" (${lamp.serial}) från bryggan?`];
    if (lamp.reachable) lines.push('Lampan har kontakt och fungerar just nu.');
    if (lamp.usedBy.length) lines.push(`Den försvinner också ur ${lamp.usedBy.join(', ')}.`);
    if (lamp.endsRoutines.length) {
      lines.push(`OBS: ${lamp.endsRoutines.join(', ')} tas bort helt, eftersom rutinen inte klarar sig utan lampan.`);
    }
    lines.push('Det går inte att ångra, men lampan kan läggas till igen med serienumret.');
    if (!confirm(lines.join('\n\n'))) return;
    remove.disabled = true;
    try {
      await api.removeLamp(lamp.id);
      toast(`${lamp.name} är borttagen`);
      onRemoved();
    } catch (e) {
      toast(e.message, true);
      remove.disabled = false;
    }
  });
  const past = el('div', { class: 'lamp-past' });
  past.hidden = true;
  const history = el('button', { class: 'btn btn-sm btn-ghost', text: 'Historik', 'aria-expanded': 'false' });
  history.addEventListener('click', async () => {
    if (past.hidden) {
      try { past.replaceChildren(historyList(await api.lampHistory(lamp.id))); }
      catch (e) { return toast(e.message, true); }
    }
    past.hidden = !past.hidden;
    history.setAttribute('aria-expanded', String(!past.hidden));
  });
  return el('div', { class: 'row between line-item lamp-row' }, [
    el('div', {}, [
      el('div', { text: lamp.name }),
      el('div', { class: 'dim lamp-meta' }, [
        `${lamp.room?.name || 'Inget rum'} · `, el('span', { class: 'mono', text: lamp.serial || '–' })]),
      !lamp.reachable && el('span', { class: 'tag tag-lost', text: '⚠ Nås inte' }),
      !lamp.reachable && lamp.outage && el('div', { class: 'dim lamp-meta', text: sinceText(lamp.outage) }),
    ]),
    el('div', { class: 'row', style: 'gap:8px' }, [
      findButton({ id: lamp.lightId, name: lamp.name, plug: lamp.plug, reachable: lamp.reachable }), history, remove]),
    past,
  ]);
}

function lampsCard() {
  const head = el('div', { class: 'eyebrow', text: 'På bryggan' });
  const formSlot = el('div');
  const rows = el('div', {}, el('div', { class: 'spinner' }));
  const open = el('button', { class: 'btn btn-primary btn-inline', text: '+ Lägg till lampa' });
  const card = el('div', { class: 'card stack' }, [head, open, formSlot, rows]);

  async function refresh() {
    try {
      const lamps = await api.lamps();
      head.textContent = `På bryggan (${lamps.length})`;
      rows.replaceChildren(...lamps.map((l) => lampRow(l, refresh)));
    } catch (e) {
      rows.replaceChildren(el('div', { text: e.message }));
    }
  }

  async function showForm() {
    open.hidden = true;
    const rooms = await api.rooms().catch(() => []);
    const { form, follow } = addForm(rooms, (message) => {
      formSlot.replaceChildren(el('div', { text: message }));
      open.hidden = false;
      refresh();
    });
    formSlot.replaceChildren(form);
    return follow;
  }

  open.addEventListener('click', showForm);
  refresh();
  // Pick up a search that was started before the page was opened.
  api.lampSearch().then(async (s) => {
    if (s?.state === 'searching') (await showForm())();
  }).catch(() => {});
  return card;
}

export function lampsView() {
  return el('div', { class: 'stack' }, [
    el('div', {}, [el('div', { class: 'eyebrow', text: 'Lägg till, hitta och ta bort' }), el('h1', { text: 'Lampor' })]),
    lampsCard(),
  ]);
}
