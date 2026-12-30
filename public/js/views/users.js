import { el, toast } from '../dom.js';
import { api } from '../api.js';

function roomChecklist(rooms, selected) {
  const set = new Set(selected || []);
  const wrap = el('div', { class: 'checklist' });
  rooms.forEach((r) => {
    const cb = el('input', { type: 'checkbox', checked: set.has(r.id) });
    cb.addEventListener('change', () => (cb.checked ? set.add(r.id) : set.delete(r.id)));
    wrap.append(el('label', { class: 'check' }, [cb, el('span', { text: r.name || 'Rum' })]));
  });
  return { wrap, get: () => [...set] };
}

function userForm(rooms, existing, onDone) {
  const name = el('input', { class: 'input', placeholder: 'Namn', value: existing?.name || '' });
  const pin = el('input', { class: 'input', type: 'text', inputmode: 'numeric',
    placeholder: existing ? 'Lämna tom för oförändrad' : 'PIN (4–8 siffror)' });
  const role = el('select', { class: 'input' }, [
    el('option', { value: 'child', selected: existing?.role !== 'admin' }, 'Eget rum'),
    el('option', { value: 'admin', selected: existing?.role === 'admin' }, 'Admin'),
  ]);
  const rl = roomChecklist(rooms, existing?.rooms);
  const save = el('button', { class: 'btn btn-primary', text: existing ? 'Spara' : 'Skapa' });
  const cancel = el('button', { class: 'btn btn-ghost', text: 'Avbryt' });

  async function submit() {
    const body = { name: name.value.trim(), role: role.value, rooms: rl.get() };
    if (!body.name) return toast('Namn krävs', true);
    if (pin.value) body.pin = pin.value;
    if (!existing && !body.pin) return toast('PIN krävs', true);
    save.disabled = true;
    try {
      existing ? await api.updateUser(existing.id, body) : await api.createUser(body);
      onDone(true);
    } catch (e) { toast(e.message, true); save.disabled = false; }
  }
  save.addEventListener('click', submit);
  cancel.addEventListener('click', () => onDone(false));

  return el('div', { class: 'card stack form' }, [
    el('div', { class: 'eyebrow', text: existing ? `Ändra ${existing.name}` : 'Ny användare' }),
    el('div', { class: 'grid2' }, [
      el('div', { class: 'field' }, [el('label', { text: 'Namn' }), name]),
      el('div', { class: 'field' }, [el('label', { text: 'Roll' }), role]),
    ]),
    el('div', { class: 'field' }, [el('label', { text: 'PIN' }), pin]),
    el('div', { class: 'field' }, [el('label', { text: 'Rum hen får styra' }), rl.wrap]),
    el('div', { class: 'row', style: 'gap:10px' }, [cancel, save]),
  ]);
}

function userCard(u, rooms, onChange) {
  const roomNames = u.rooms.map((id) => rooms.find((r) => r.id === id)?.name || '–').join(', ') || 'Inga rum';
  const edit = el('button', { class: 'btn btn-sm btn-ghost', text: 'Ändra' });
  edit.addEventListener('click', () => onChange('edit', u));
  const del = el('button', { class: 'btn btn-sm btn-ghost', text: 'Ta bort' });
  del.addEventListener('click', async () => {
    if (!confirm(`Ta bort ${u.name}?`)) return;
    try { await api.deleteUser(u.id); onChange('deleted'); }
    catch (e) { toast(e.message, true); }
  });
  return el('div', { class: 'card stack' }, [
    el('div', { class: 'row between' }, [
      el('div', { class: 'row', style: 'gap:10px' }, [
        el('h3', { text: u.name }),
        el('span', { class: 'tag', text: u.role === 'admin' ? 'Admin' : 'Eget rum' }),
      ]),
    ]),
    el('div', { class: 'dim', text: roomNames }),
    el('div', { class: 'row', style: 'gap:8px' }, [edit, del]),
  ]);
}

export function usersView() {
  const list = el('div', { class: 'card-grid' });
  const newBtn = el('button', { class: 'btn btn-primary btn-inline', text: '+ Ny användare' });
  const root = el('div', { class: 'stack' }, [
    el('div', {}, [el('div', { class: 'eyebrow', text: 'Hushållet' }), el('h1', { text: 'Rum & konton' })]),
    newBtn,
    list,
  ]);

  let rooms = [];

  async function refresh() {
    list.replaceChildren(el('div', { class: 'center-screen', style: 'min-height:160px' }, el('div', { class: 'spinner' })));
    try {
      const [users, rms] = await Promise.all([api.users(), api.rooms()]);
      rooms = rms;
      list.replaceChildren(...users.map((u) => userCard(u, rooms, handle)));
    } catch (e) {
      list.replaceChildren(el('div', { class: 'card', text: e.message }));
    }
  }

  function handle(action) {
    if (action === 'deleted') return refresh();
    if (action === 'edit') openForm(arguments[1]);
  }

  function openForm(existing) {
    newBtn.style.display = 'none';
    const form = userForm(rooms, existing, (saved) => {
      form.remove();
      newBtn.style.display = '';
      if (saved) toast(existing ? 'Sparat' : 'Användare skapad');
      refresh();
    });
    root.insertBefore(form, list);
    form.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  newBtn.addEventListener('click', () => openForm(null));
  refresh();
  return root;
}
