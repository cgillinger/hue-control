import { initTheme, cycleTheme, getThemes } from './theme.js';
import { el, toast } from './dom.js';
import { api } from './api.js';
import { loginView } from './views/login.js';
import { effectsView } from './views/effects.js';
import { schedulesView } from './views/schedules.js';
import { usersView } from './views/users.js';
import { bridgeView } from './views/bridge.js';
import { switchesView } from './views/switches.js';

// Route table. `all` = every signed-in user; `admin` = admins only.
const ROUTES = [
  { id: 'effekter', label: 'Effekter', icon: '✨', view: effectsView, all: true },
  { id: 'scheman', label: 'Scheman', icon: '☀', view: schedulesView, admin: true },
  { id: 'knappar', label: 'Knappar', icon: '⊚', view: switchesView, admin: true },
  { id: 'rum', label: 'Rum & barn', icon: '⌂', view: usersView, admin: true },
  { id: 'brygga', label: 'Brygga', icon: '◉', view: bridgeView, admin: true },
];

const appRoot = document.getElementById('app');

function bulbIcon() {
  return el('span', {
    html:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
      '<path d="M9 18h6M10 21h4"/><path d="M12 2a7 7 0 0 0-4 12.7c.6.5.9 1.2 1 2.3h6c.1-1.1.4-1.8 1-2.3A7 7 0 0 0 12 2Z"/></svg>',
  });
}

function topbar(user) {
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
  return el('header', { class: 'topbar' }, [
    el('div', { class: 'brand', text: 'Ljuset hemma' }),
    who,
    bulb,
  ]);
}

function mountApp(user) {
  const routes = ROUTES.filter((r) => r.all || (r.admin && user.role === 'admin'));
  const content = el('main', { class: 'view stack' });
  let current = routes[0].id;
  let nav = null;

  function render() {
    const route = routes.find((r) => r.id === current);
    content.replaceChildren(route.view(user));
    window.scrollTo(0, 0);
    nav?.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('on', b.dataset.route === current));
  }

  if (routes.length > 1) {
    nav = el('nav', { class: 'nav' }, routes.map((r) => {
      const b = el('button', { class: 'nav-btn', 'data-route': r.id, 'aria-label': r.label }, [
        el('span', { class: 'nav-ic', text: r.icon }),
        el('span', { class: 'nav-lbl', text: r.label }),
      ]);
      b.addEventListener('click', () => { current = r.id; render(); });
      return b;
    }));
  }

  const app = el('div', { class: 'app' }, [topbar(user), content]);
  render();
  appRoot.replaceChildren(el('div', {}, [app, nav].filter(Boolean)));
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
    appRoot.replaceChildren(loginView(() => location.reload()));
    return;
  }
  mountApp(user);
}

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}

start();
