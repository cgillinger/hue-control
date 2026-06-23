import { el } from '../dom.js';
import { api } from '../api.js';

// Name + PIN sign-in. Calls onSuccess(user) once authenticated.
export function loginView(onSuccess) {
  const name = el('input', { class: 'input', placeholder: 'Ditt namn', autocomplete: 'username' });
  const pin = el('input', {
    class: 'input', type: 'password', inputmode: 'numeric',
    placeholder: 'PIN', autocomplete: 'current-password',
  });
  const err = el('div', { class: 'dim', style: 'min-height:1.2em; color:var(--accent2); font-size:0.88rem' });
  const btn = el('button', { class: 'btn btn-primary', type: 'submit', text: 'Logga in' });

  async function submit() {
    err.textContent = '';
    btn.disabled = true;
    try {
      const user = await api.login(name.value.trim(), pin.value);
      onSuccess(user);
    } catch (e) {
      err.textContent = e.message;
      btn.disabled = false;
    }
  }

  const form = el('form', { class: 'card stack', onsubmit: (e) => { e.preventDefault(); submit(); } }, [
    el('div', { class: 'eyebrow', text: 'Ljuset hemma' }),
    el('h1', { text: 'Välkommen' }),
    el('div', { class: 'field' }, [el('label', { text: 'Namn' }), name]),
    el('div', { class: 'field' }, [el('label', { text: 'PIN' }), pin]),
    err,
    btn,
  ]);

  return el('div', { class: 'center-screen' },
    el('div', { style: 'width:100%; max-width:380px' }, form));
}
