import { initTheme, cycleTheme, getThemes } from './theme.js';
import { el, toast } from './dom.js';
import { api } from './api.js';
import { loginView } from './views/login.js';
import { effectsView } from './views/effects.js';

const root = document.getElementById('app');
const mount = (node) => root.replaceChildren(node);

function bulbIcon() {
  return el('span', {
    html:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
      '<path d="M9 18h6M10 21h4"/><path d="M12 2a7 7 0 0 0-4 12.7c.6.5.9 1.2 1 2.3h6c.1-1.1.4-1.8 1-2.3A7 7 0 0 0 12 2Z"/></svg>',
  });
}

function shell(user, content) {
  const themeName = () => getThemes().find((t) => t.id === document.documentElement.dataset.theme)?.name;
  const bulb = el('button', { class: 'bulb', title: `Tema: ${themeName()}`, 'aria-label': 'Byt tema' }, bulbIcon());
  bulb.addEventListener('click', () => {
    cycleTheme();
    bulb.title = `Tema: ${themeName()}`;
    toast(`Tema: ${themeName()}`);
  });

  const who = el('button', { class: 'who', title: 'Logga ut', text: user.name });
  who.addEventListener('click', async () => {
    if (!confirm('Logga ut?')) return;
    try { await api.logout(); } catch { /* ignore */ }
    location.reload();
  });

  const top = el('header', { class: 'topbar' }, [
    el('div', { class: 'brand', text: 'Ljuset hemma' }),
    who,
    bulb,
  ]);
  return el('div', { class: 'app' }, [top, content]);
}

async function start() {
  initTheme();

  let user = null;
  try {
    user = await api.me();
  } catch {
    /* not signed in */
  }

  if (!user) {
    mount(loginView(() => location.reload()));
    return;
  }
  mount(shell(user, effectsView(user)));
}

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}

start();
