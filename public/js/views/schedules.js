import { el, toast } from '../dom.js';
import { api } from '../api.js';

const DAYS = [
  { iso: 1, lbl: 'Må' }, { iso: 2, lbl: 'Ti' }, { iso: 3, lbl: 'On' },
  { iso: 4, lbl: 'To' }, { iso: 5, lbl: 'Fr' }, { iso: 6, lbl: 'Lö' }, { iso: 7, lbl: 'Sö' },
];
const FADES = [
  { ms: 300000, lbl: '5 min' }, { ms: 600000, lbl: '10 min' },
  { ms: 900000, lbl: '15 min' }, { ms: 1800000, lbl: '30 min' },
];

// The signature: a small sunrise curve that encodes the real wake-up — the rise
// width tracks the fade length, the peak height tracks the target brightness.
function sunriseArc(brightness, durationMs) {
  const min = Math.min(durationMs / 60000, 30);
  const peakX = 30 + (min / 30) * 120; // wider rise = longer fade
  const peakY = 56 - (Math.max(brightness, 1) / 100) * 44; // higher = brighter
  const path = `M6,56 C${peakX * 0.5},56 ${peakX * 0.7},${peakY} ${peakX},${peakY} L234,${peakY}`;
  const fill = `M6,56 C${peakX * 0.5},56 ${peakX * 0.7},${peakY} ${peakX},${peakY} L234,${peakY} L234,60 L6,60 Z`;
  return `<svg class="arc" viewBox="0 0 240 64" preserveAspectRatio="none" aria-hidden="true">
    <defs><linearGradient id="ag" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="var(--accent)" stop-opacity="0.32"/>
      <stop offset="1" stop-color="var(--accent)" stop-opacity="0"/>
    </linearGradient></defs>
    <line x1="6" y1="56" x2="234" y2="56" stroke="var(--line)" stroke-width="1"/>
    <path d="${fill}" fill="url(#ag)"/>
    <path d="${path}" fill="none" stroke="var(--accent)" stroke-width="2.5" stroke-linecap="round"/>
    <circle cx="${peakX}" cy="${peakY}" r="5.5" fill="var(--accent)"/>
  </svg>`;
}

function dayPicker(selected) {
  const set = new Set(selected);
  const row = el('div', { class: 'days' });
  DAYS.forEach((d) => {
    const b = el('button', { type: 'button', class: 'day' + (set.has(d.iso) ? ' on' : ''), text: d.lbl });
    b.addEventListener('click', () => {
      set.has(d.iso) ? set.delete(d.iso) : set.add(d.iso);
      b.classList.toggle('on');
    });
    row.append(b);
  });
  return { row, get: () => [...set].sort((a, b) => a - b) };
}

function daysLabel(days) {
  if (days.length === 7) return 'Varje dag';
  if (days.join() === '1,2,3,4,5') return 'Vardagar';
  if (days.join() === '6,7') return 'Helg';
  return days.map((d) => DAYS.find((x) => x.iso === d).lbl).join(' ');
}

function scheduleForm(rooms, existing, onDone) {
  const name = el('input', { class: 'input', placeholder: 'T.ex. Morgon Alva', value: existing?.name || '' });
  const room = el('select', { class: 'input' },
    rooms.map((r) => el('option', { value: r.id, selected: existing?.roomId === r.id }, r.name || 'Rum')));
  const time = el('input', { class: 'input', type: 'time', value: existing?.time || '06:45' });
  const days = dayPicker(existing?.days || [1, 2, 3, 4, 5]);
  const bright = el('input', { type: 'range', min: '1', max: '100', value: String(existing?.action?.brightness ?? 100) });
  const brightVal = el('span', { class: 'mono dim', text: `${bright.value}%` });
  bright.addEventListener('input', () => (brightVal.textContent = `${bright.value}%`));
  const fade = el('select', { class: 'input' },
    FADES.map((f) => el('option', { value: String(f.ms), selected: (existing?.action?.durationMs ?? 600000) === f.ms }, f.lbl)));

  const save = el('button', { class: 'btn btn-primary', text: existing ? 'Spara' : 'Skapa schema' });
  const cancel = el('button', { class: 'btn btn-ghost', text: 'Avbryt' });

  async function submit() {
    const payload = {
      name: name.value.trim(),
      roomId: room.value,
      time: time.value,
      days: days.get(),
      action: { brightness: Number(bright.value), durationMs: Number(fade.value) },
    };
    if (!payload.name) return toast('Schemat behöver ett namn', true);
    if (!payload.days.length) return toast('Välj minst en dag', true);
    save.disabled = true;
    try {
      const res = existing
        ? await api.updateSchedule(existing.id, payload)
        : await api.createSchedule(payload);
      onDone(res);
    } catch (e) {
      toast(e.message, true);
      save.disabled = false;
    }
  }
  save.addEventListener('click', submit);
  cancel.addEventListener('click', () => onDone(null));

  return el('div', { class: 'card stack form' }, [
    el('div', { class: 'eyebrow', text: existing ? 'Ändra schema' : 'Nytt schema' }),
    el('div', { class: 'field' }, [el('label', { text: 'Namn' }), name]),
    el('div', { class: 'field' }, [el('label', { text: 'Rum' }), room]),
    el('div', { class: 'grid2' }, [
      el('div', { class: 'field' }, [el('label', { text: 'Tid' }), time]),
      el('div', { class: 'field' }, [el('label', { text: 'Tona in under' }), fade]),
    ]),
    el('div', { class: 'field' }, [el('label', { text: 'Dagar' }), days.row]),
    el('div', { class: 'field' }, [
      el('div', { class: 'row between' }, [el('label', { text: 'Målljus' }), brightVal]),
      bright,
    ]),
    el('div', { class: 'row', style: 'gap:10px' }, [cancel, save]),
  ]);
}

function scheduleCard(s, roomName, onChange) {
  const toggle = el('button', {
    class: 'switch' + (s.enabled ? ' on' : ''), 'aria-label': 'Av/på', role: 'switch',
  }, el('span', { class: 'knob' }));
  toggle.addEventListener('click', async () => {
    const next = !s.enabled;
    try { await api.updateSchedule(s.id, { enabled: next }); s.enabled = next; toggle.classList.toggle('on', next); }
    catch (e) { toast(e.message, true); }
  });

  const test = el('button', { class: 'btn btn-sm btn-ghost', text: 'Testa nu' });
  test.addEventListener('click', async () => {
    test.disabled = true;
    try { await api.runSchedule(s.id); toast('Kör schemat …'); }
    catch (e) { toast(e.message, true); }
    finally { test.disabled = false; }
  });
  const edit = el('button', { class: 'btn btn-sm btn-ghost', text: 'Ändra' });
  edit.addEventListener('click', () => onChange('edit', s));
  const del = el('button', { class: 'btn btn-sm btn-ghost', text: 'Ta bort' });
  del.addEventListener('click', async () => {
    if (!confirm(`Ta bort "${s.name}"?`)) return;
    try { await api.deleteSchedule(s.id); onChange('deleted'); }
    catch (e) { toast(e.message, true); }
  });

  return el('div', { class: 'card stack' + (s.enabled ? '' : ' off') }, [
    el('div', { class: 'row between' }, [el('h3', { text: s.name }), toggle]),
    el('div', { class: 'row', style: 'gap:10px; flex-wrap:wrap' }, [
      el('span', { class: 'dim', text: roomName }),
      el('span', { class: 'mono', text: s.time }),
      el('span', { class: 'dim', text: daysLabel(s.days) }),
    ]),
    el('div', { class: 'arc-wrap', html: sunriseArc(s.action?.brightness ?? 100, s.action?.durationMs ?? 600000) }),
    el('div', { class: 'row', style: 'gap:8px' }, [test, edit, del]),
  ]);
}

export function schedulesView() {
  const list = el('div', { class: 'card-grid' });
  const newBtn = el('button', { class: 'btn btn-primary btn-inline', text: '+ Nytt schema' });
  const root = el('div', { class: 'stack' }, [
    el('div', { class: 'row between' }, [
      el('div', {}, [el('div', { class: 'eyebrow', text: 'Tänd på bestämda tider' }), el('h1', { text: 'Väckningar' })]),
    ]),
    newBtn,
    list,
  ]);

  let rooms = [];
  const roomName = (id) => rooms.find((r) => r.id === id)?.name || 'Okänt rum';

  async function refresh() {
    list.replaceChildren(el('div', { class: 'center-screen', style: 'min-height:160px' }, el('div', { class: 'spinner' })));
    try {
      const [sch, rms] = await Promise.all([api.schedules(), api.rooms()]);
      rooms = rms;
      if (!sch.length) {
        list.replaceChildren(el('div', { class: 'card dim', text: 'Inga scheman än. Skapa en väckning med knappen ovan.' }));
        return;
      }
      list.replaceChildren(...sch.map((s) => scheduleCard(s, roomName(s.roomId), handle)));
    } catch (e) {
      list.replaceChildren(el('div', { class: 'card', text: e.message }));
    }
  }

  function handle(action) {
    if (action === 'deleted') { refresh(); return; }
    if (action === 'edit') { openForm(arguments[1]); }
  }

  function openForm(existing) {
    newBtn.style.display = 'none';
    const form = scheduleForm(rooms, existing, (res) => {
      form.remove();
      newBtn.style.display = '';
      if (res) {
        if (res.bridgeConflicts?.length) offerTakeover(res);
        else toast(existing ? 'Schemat sparat' : 'Schema skapat');
      }
      refresh();
    });
    root.insertBefore(form, list);
    form.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  // When a new schedule collides with a bridge routine, offer to pause it.
  function offerTakeover(res) {
    const names = res.bridgeConflicts.map((c) => c.name).join(', ');
    const take = el('button', { class: 'btn btn-sm btn-primary', text: 'Pausa dem' });
    const card = el('div', { class: 'card stack warn' }, [
      el('div', { class: 'eyebrow', text: 'Krock på bryggan' }),
      el('div', { text: `Rummet har redan rutiner på bryggan: ${names}. De kan krocka med väckningen.` }),
      el('div', { class: 'row', style: 'gap:8px' }, [take]),
    ]);
    take.addEventListener('click', async () => {
      try { await api.updateSchedule(res.id, { disableBridgeConflicts: true }); toast('Bryggans rutiner pausade'); card.remove(); }
      catch (e) { toast(e.message, true); }
    });
    root.insertBefore(card, list);
  }

  newBtn.addEventListener('click', () => openForm(null));
  refresh();
  return root;
}
