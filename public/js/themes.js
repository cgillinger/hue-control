// Theme registry — the single extension point for the whole UI's look.
//
// A theme is pure data: an id, a display name, an ambient style, and a set of
// design tokens (CSS custom properties). The engine (theme.js) applies the
// tokens to :root and the switcher renders straight from this list, so adding a
// new theme — "Art Deco", "Svensk skog", whatever — means appending one object
// here. No component code changes; components only ever read these tokens.
//
// Token contract every theme must fill:
//   bg, bg2        page background (bg2 = subtle second stop)
//   surface, surfaceHi   cards / raised surfaces
//   text, textDim  primary / secondary text
//   line           hairlines and borders
//   accent, accentInk    primary accent + readable ink on top of it
//   accent2, accent3     secondary accents (effect pads, highlights)
//   glowA/B/C      the three lights behind the ambient glow
//   radius         corner softness (px)
//
// ambient: 'static' | 'rotate' | 'shimmer' — how the signature glow behaves.

export const THEMES = [
  {
    id: 'lugn',
    name: 'Lugn',
    blurb: 'Dämpad glödlampa',
    ambient: 'static',
    tokens: {
      bg: '#15131c', bg2: '#1a1724',
      surface: '#1e1b27', surfaceHi: '#262232',
      text: '#ece6f0', textDim: '#9b93a8', line: '#322c3f',
      accent: '#f0b15a', accentInk: '#2a1c08',
      accent2: '#e8836b', accent3: '#c9a9ff',
      glowA: '#f0b15a', glowB: '#e8836b', glowC: '#3a2d5c',
      radius: '18',
    },
  },
  {
    id: 'disco',
    name: 'Disco',
    blurb: 'Neon och rörlig glöd',
    ambient: 'rotate',
    tokens: {
      bg: '#0b0a14', bg2: '#120a1c',
      surface: '#17132a', surfaceHi: '#201a3a',
      text: '#f6f0ff', textDim: '#a99fc4', line: '#2c2350',
      accent: '#ff2e9a', accentInk: '#1a0010',
      accent2: '#20e3ff', accent3: '#c6ff3d',
      glowA: '#ff2e9a', glowB: '#20e3ff', glowC: '#8b5cff',
      radius: '22',
    },
  },
  {
    id: 'nyar',
    name: 'Nyår',
    blurb: 'Guld på midnatt',
    ambient: 'shimmer',
    tokens: {
      bg: '#0a0e1a', bg2: '#0c1124',
      surface: '#121831', surfaceHi: '#1b2444',
      text: '#f4ecd6', textDim: '#9aa3bf', line: '#26304f',
      accent: '#f5cf6b', accentInk: '#1c1605',
      accent2: '#cfd6e6', accent3: '#7da6ff',
      glowA: '#f5cf6b', glowB: '#cdb678', glowC: '#28407a',
      radius: '14',
    },
  },
];

export const DEFAULT_THEME = 'lugn';
