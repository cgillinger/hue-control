// Theme engine. Applies a registry theme's tokens to the document, remembers the
// choice, and notifies listeners. Knows nothing about specific themes — it just
// reads themes.js, so new themes work automatically.
import { THEMES, DEFAULT_THEME } from './themes.js';

const STORAGE_KEY = 'hue.theme';
const listeners = new Set();

// Convert a camelCase token name to its CSS custom property (--token-name).
function cssVar(name) {
  return '--' + name.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase());
}

export function getThemes() {
  return THEMES.map((t) => ({ id: t.id, name: t.name, blurb: t.blurb, ambient: t.ambient }));
}

export function currentTheme() {
  return localStorage.getItem(STORAGE_KEY) || DEFAULT_THEME;
}

export function applyTheme(id) {
  const theme = THEMES.find((t) => t.id === id) || THEMES.find((t) => t.id === DEFAULT_THEME);
  const root = document.documentElement;
  for (const [name, value] of Object.entries(theme.tokens)) {
    root.style.setProperty(cssVar(name), value);
  }
  root.dataset.theme = theme.id;
  root.dataset.ambient = theme.ambient;
  localStorage.setItem(STORAGE_KEY, theme.id);
  // Keep the browser UI (status bar / address bar) in step with the theme.
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme.tokens.bg);
  listeners.forEach((fn) => fn(theme.id));
}

// Switch to the next theme in the registry — drives the bulb button.
export function cycleTheme() {
  const ids = THEMES.map((t) => t.id);
  const next = ids[(ids.indexOf(currentTheme()) + 1) % ids.length];
  applyTheme(next);
  return next;
}

export function onThemeChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function initTheme() {
  applyTheme(currentTheme());
}
