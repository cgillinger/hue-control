import { initTheme, cycleTheme, getThemes } from './theme.js';
import { el, toast } from './dom.js';
import { api } from './api.js';
import { loginView } from './views/login.js';
import { effectsView } from './views/effects.js';
import { schedulesView } from './views/schedules.js';
import { usersView } from './views/users.js';
import { bridgeView } from './views/bridge.js';
import { switchesView } from './views/switches.js';
import { lampsView } from './views/lamps.js';
import { keepUpdated, versionText } from './update.js';

// Route table. `all` = every signed-in user; the rest are for admins only.
const ROUTES = [
  { id: 'effekter', label: 'Hem', hint: 'Tänd, släck och effekter', icon: '⌂', view: effectsView, all: true },
  { id: 'lampor', label: 'Lampor', hint: 'Lägg till, hitta och ta bort', icon: '✦', view: lampsView },
  { id: 'knappar', label: 'Strömbrytare', hint: 'Välj vad knapparna gör', icon: '⊚', view: switchesView },
  { id: 'scheman', label: 'Väckningar', hint: 'Tänd på bestämda tider', icon: '☀', view: schedulesView },
  { id: 'rum', label: 'Rum & konton', hint: 'Konton och PIN-koder', icon: '☺', view: usersView },
  { id: 'brygga', label: 'Brygga', hint: 'Anslutning och rutiner', icon: '◉', view: bridgeView },
];

// From this width the menu is a column beside the page instead of on top of it.
const WIDE = window.matchMedia('(min-width: 900px)');

const appRoot = document.getElementById('app');

function bulbIcon() {
  return el('span', {
    html:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
      '<path d="M9 18h6M10 21h4"/><path d="M12 2a7 7 0 0 0-4 12.7c.6.5.9 1.2 1 2.3h6c.1-1.1.4-1.8 1-2.3A7 7 0 0 0 12 2Z"/></svg>',
  });
}

function topbar(user, menuButton) {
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
    menuButton,
    el('div', { class: 'brand', text: 'Ljuset hemma' }),
    who,
    bulb,
  ]);
}

// The menu to the left. On a wide screen it starts open and remembers being
// closed; on a phone it covers the page and closes after each choice.
function sideMenu(routes, shell, go) {
  const button = el('button', { class: 'menu-btn', 'aria-label': 'Meny', 'aria-controls': 'menu' },
    el('span', { class: 'burger' }, [el('i'), el('i'), el('i')]));
  const items = routes.map((r) => el('button', { class: 'menu-item', 'data-route': r.id, onclick: () => {
    go(r.id);
    if (!WIDE.matches) set(false);
  } }, [
    el('span', { class: 'menu-ic', 'aria-hidden': 'true', text: r.icon }),
    el('span', {}, [el('span', { class: 'menu-lbl', text: r.label }), el('span', { class: 'menu-hint', text: r.hint })]),
  ]));
  const menu = el('nav', { class: 'menu', id: 'menu', 'aria-label': 'Meny' },
    [...items, el('div', { class: 'version', text: versionText })]);
  const scrim = el('div', { class: 'scrim', onclick: () => set(false) });

  function set(open) {
    shell.classList.toggle('menu-open', open);
    button.setAttribute('aria-expanded', String(open));
    if (!open && menu.contains(document.activeElement)) button.focus();
  }
  const fit = () => set(WIDE.matches && localStorage.getItem('menu') !== 'closed');

  button.addEventListener('click', () => {
    const open = !shell.classList.contains('menu-open');
    set(open);
    if (WIDE.matches) localStorage.setItem('menu', open ? 'open' : 'closed');
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !WIDE.matches) set(false);
  });
  WIDE.addEventListener('change', fit);
  fit();

  const mark = (id) => items.forEach((b) => {
    b.classList.toggle('on', b.dataset.route === id);
    if (b.dataset.route === id) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  return { button, menu, scrim, mark };
}

function mountApp(user) {
  const routes = ROUTES.filter((r) => r.all || user.role === 'admin');
  const content = el('main', { class: 'view stack' });
  const shell = el('div', { class: 'shell' });

  function go(id) {
    content.replaceChildren(routes.find((r) => r.id === id).view(user));
    window.scrollTo(0, 0);
    side?.mark(id);
  }

  // With a single page there is nothing to choose between.
  const side = routes.length > 1 ? sideMenu(routes, shell, go) : null;
  shell.append(...[
    side?.menu,
    side?.scrim,
    el('div', { class: 'app' }, [
      topbar(user, side?.button), content, !side && el('div', { class: 'version', text: versionText })]),
  ].filter(Boolean));
  go(routes[0].id);
  appRoot.replaceChildren(shell);
}

async function start() {
  initTheme();
  keepUpdated();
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
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(() => {}));
}

start();
