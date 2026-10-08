'use strict';
// Theme model shared by main (validation/persistence) and renderer (apply). Pure: no DOM, no fs.
// Loads in Node (require) and in the renderer (window.Theme) so there is one source of truth.
(function (root) {
  const KEYS = [
    'bg', 'panel', 'panel2', 'border', 'text', 'muted', 'accent', 'success', 'warning', 'danger',
    'termBg', 'termFg', 'termCursor',
    'chip1', 'chip2', 'chip3', 'chip4', 'chip5', 'chip6', 'chip7', 'chip8',
  ];
  const LABELS = {
    bg: 'Background', panel: 'Panel', panel2: 'Panel 2', border: 'Border', text: 'Text', muted: 'Muted text',
    accent: 'Accent', success: 'Success', warning: 'Warning', danger: 'Danger',
    termBg: 'Terminal background', termFg: 'Terminal text', termCursor: 'Terminal cursor',
    chip1: 'Agent chip 1', chip2: 'Agent chip 2', chip3: 'Agent chip 3', chip4: 'Agent chip 4',
    chip5: 'Agent chip 5', chip6: 'Agent chip 6', chip7: 'Agent chip 7', chip8: 'Agent chip 8',
  };
  const CSS_VAR = {
    bg: '--bg', panel: '--panel', panel2: '--panel-2', border: '--border', text: '--text', muted: '--muted',
    accent: '--accent', success: '--ok', warning: '--warn', danger: '--bad',
    termBg: '--term-bg', termFg: '--term-fg', termCursor: '--term-cursor',
  };
  for (let i = 1; i <= 8; i++) CSS_VAR['chip' + i] = '--chip-' + i;

  const midnight = {
    bg: '#1b1b1d', panel: '#232326', panel2: '#2b2b2f', border: '#37373c', text: '#ececee', muted: '#9a9aa3',
    accent: '#d97757', success: '#5fb57a', warning: '#e7b84f', danger: '#e06c6c',
    termBg: '#151517', termFg: '#ececee', termCursor: '#d97757',
    chip1: '#c9a0ff', chip2: '#ffb86c', chip3: '#8fd3ff', chip4: '#e7b84f', chip5: '#6fd0c0', chip6: '#7aa2f7', chip7: '#f08fc0', chip8: '#9ad06a',
  };
  const PRESETS = {
    midnight: { label: 'Midnight', colors: midnight },
    neon: {
      label: 'Neon', colors: {
        bg: '#0b0720', panel: '#130d30', panel2: '#1c1442', border: '#3d2d80', text: '#e8f6ff', muted: '#a3acdc',
        accent: '#00e5ff', success: '#39ff9a', warning: '#ffd84a', danger: '#ff4d8d',
        termBg: '#070416', termFg: '#e0f7ff', termCursor: '#c26bff',
        chip1: '#c26bff', chip2: '#00e5ff', chip3: '#ff6bd6', chip4: '#ffd84a', chip5: '#39ff9a', chip6: '#7aa2ff', chip7: '#ff4d8d', chip8: '#9dff6b',
      },
    },
    sakura: {
      label: 'Sakura', colors: {
        bg: '#fff0f5', panel: '#ffe3ed', panel2: '#ffd3e3', border: '#eeb0c9', text: '#431a2e', muted: '#7d4a65',
        accent: '#c2255c', success: '#23784a', warning: '#8a5a00', danger: '#c12a2a',
        termBg: '#fff8fb', termFg: '#431a2e', termCursor: '#c2255c',
        chip1: '#8e44ad', chip2: '#a8550f', chip3: '#0d7fa0', chip4: '#8f6a00', chip5: '#147a69', chip6: '#3b5bdb', chip7: '#c2255c', chip8: '#3f7a14',
      },
    },
    forest: {
      label: 'Forest', colors: {
        bg: '#0f1a14', panel: '#15241b', panel2: '#1c3025', border: '#2f4f3d', text: '#e6f2ea', muted: '#93b5a1',
        accent: '#5fd08a', success: '#7bd88f', warning: '#e0c04f', danger: '#e87f70',
        termBg: '#0a130e', termFg: '#dcefe2', termCursor: '#8be0a8',
        chip1: '#b7a0e8', chip2: '#e8a95c', chip3: '#7fd0e0', chip4: '#e0c04f', chip5: '#5fd0b0', chip6: '#8aa8f0', chip7: '#e890b8', chip8: '#a8d860',
      },
    },
    light: {
      label: 'Light', colors: {
        bg: '#f6f6f8', panel: '#ffffff', panel2: '#ececf0', border: '#cfcfd8', text: '#1d1d22', muted: '#5a5a66',
        accent: '#c4501f', success: '#1f7a45', warning: '#8f5f00', danger: '#c42b2b',
        termBg: '#ffffff', termFg: '#1d1d22', termCursor: '#c4501f',
        chip1: '#7b3fc4', chip2: '#b45a12', chip3: '#0b78a8', chip4: '#9a6f00', chip5: '#12806e', chip6: '#3558d4', chip7: '#c0306e', chip8: '#4a7f1a',
      },
    },
    dracula: { label: 'Dracula', colors: { ...midnight, bg: '#181820', panel: '#20202a', panel2: '#292936', border: '#3d3d50', text: '#f8f8f2', muted: '#b4b4c0', accent: '#bd93f9', success: '#50fa7b', warning: '#f1fa8c', danger: '#ff5555', termBg: '#12121a', termFg: '#f8f8f2', termCursor: '#ff79c6', chip1: '#bd93f9', chip2: '#ffb86c', chip3: '#8be9fd', chip4: '#f1fa8c', chip5: '#50fa7b', chip6: '#8be9fd', chip7: '#ff79c6', chip8: '#50fa7b' } },
    nord: { label: 'Nord', colors: { ...midnight, bg: '#202a35', panel: '#273340', panel2: '#303e4d', border: '#435365', text: '#eceff4', muted: '#b6c2d0', accent: '#88c0d0', success: '#a3be8c', warning: '#ebcb8b', danger: '#ff7b82', termBg: '#1b242e', termFg: '#eceff4', termCursor: '#88c0d0', chip1: '#b48ead', chip2: '#d08770', chip3: '#88c0d0', chip4: '#ebcb8b', chip5: '#8fbcbb', chip6: '#81a1c1', chip7: '#ff8ca4', chip8: '#a3be8c' } },
    solarizedDark: { label: 'Solarized Dark', colors: { ...midnight, bg: '#002b36', panel: '#073642', panel2: '#10434f', border: '#31545b', text: '#fdf6e3', muted: '#b5c5c7', accent: '#2ec4b6', success: '#c2d94c', warning: '#ffd34e', danger: '#ff6f69', termBg: '#00212a', termFg: '#fdf6e3', termCursor: '#2aa198', chip1: '#ff66cc', chip2: '#ff9955', chip3: '#64d8ff', chip4: '#ffe066', chip5: '#5eead4', chip6: '#84a7ff', chip7: '#ff8fbd', chip8: '#b6f36b' } },
    catppuccin: { label: 'Catppuccin', colors: { ...midnight, bg: '#1e1e2e', panel: '#262638', panel2: '#303047', border: '#494960', text: '#f5e0dc', muted: '#bdb9ca', accent: '#cba6f7', success: '#a6e3a1', warning: '#f9e2af', danger: '#f38ba8', termBg: '#181825', termFg: '#f5e0dc', termCursor: '#f5c2e7', chip1: '#cba6f7', chip2: '#fab387', chip3: '#89dceb', chip4: '#f9e2af', chip5: '#a6e3a1', chip6: '#89b4fa', chip7: '#f5c2e7', chip8: '#a6e3a1' } },
    highContrast: { label: 'High Contrast', colors: { ...midnight, bg: '#000000', panel: '#080808', panel2: '#171717', border: '#777777', text: '#ffffff', muted: '#cccccc', accent: '#00ffff', success: '#00ff00', warning: '#ffff00', danger: '#ff5555', termBg: '#000000', termFg: '#ffffff', termCursor: '#00ffff', chip1: '#ff55ff', chip2: '#ff9955', chip3: '#55ffff', chip4: '#ffff55', chip5: '#55ff99', chip6: '#7799ff', chip7: '#ff77bb', chip8: '#aaff55' } },
  };
  const DEFAULT_PRESET = 'midnight';
  const LIMITS = { uiFont: [11, 20, 14], termFont: [10, 24, 14] }; // min, max, default

  const isHex = (v) => typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v);
  const normHex = (v) => (isHex(v) ? v.toLowerCase() : null);
  const clampInt = (v, [min, max, def]) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def; };

  /** Full color map: preset base + validated overrides (invalid entries ignored). */
  function resolveColors(presetName, overrides) {
    const p = PRESETS[presetName] ? presetName : DEFAULT_PRESET;
    const out = { ...PRESETS[p].colors };
    if (overrides && typeof overrides === 'object') {
      for (const k of KEYS) { const h = normHex(overrides[k]); if (h) out[k] = h; }
    }
    return out;
  }
  /** Validate whatever came from disk/IPC into a safe appearance object. Never throws. */
  function sanitizeAppearance(raw, legacyFont) {
    const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const preset = Object.prototype.hasOwnProperty.call(PRESETS, r.preset) ? r.preset : DEFAULT_PRESET;
    const base = PRESETS[preset].colors;
    const colors = {};
    if (r.colors && typeof r.colors === 'object') {
      for (const k of KEYS) { const h = normHex(r.colors[k]); if (h && h !== base[k]) colors[k] = h; }
    }
    return {
      preset, colors,
      uiFontSize: clampInt(r.uiFontSize, LIMITS.uiFont),
      termFontSize: clampInt(r.termFontSize != null ? r.termFontSize : legacyFont, LIMITS.termFont),
    };
  }

  // ---- color math ----
  const hexToRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const rgbToHex = (r, g, b) => '#' + [r, g, b].map((x) => Math.round(Math.min(255, Math.max(0, x))).toString(16).padStart(2, '0')).join('');
  function luminance(hex) {
    const [r, g, b] = hexToRgb(hex).map((c) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  function contrast(a, b) {
    const la = luminance(a), lb = luminance(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  }
  /** Readable text color (near-black or white) for a given background. */
  const inkFor = (bg) => (contrast(bg, '#14141a') >= contrast(bg, '#ffffff') ? '#14141a' : '#ffffff');
  function hsvToHex(h, s, v) {
    const f = (n) => { const k = (n + h / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); };
    return rgbToHex(f(5) * 255, f(3) * 255, f(1) * 255);
  }
  function hexToHsv(hex) {
    const [r, g, b] = hexToRgb(hex).map((x) => x / 255);
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    let h = 0;
    if (d) { if (max === r) h = ((g - b) / d) % 6; else if (max === g) h = (b - r) / d + 2; else h = (r - g) / d + 4; h *= 60; if (h < 0) h += 360; }
    return { h, s: max ? d / max : 0, v: max };
  }
  const mix = (a, b, t) => { const x = hexToRgb(a), y = hexToRgb(b); return rgbToHex(x[0] + (y[0] - x[0]) * t, x[1] + (y[1] - x[1]) * t, x[2] + (y[2] - x[2]) * t); };

  /** CSS custom properties (name -> value) for a resolved color map + font sizes. */
  function cssVars(colors, appearance) {
    const out = {};
    for (const k of KEYS) out[CSS_VAR[k]] = colors[k];
    const inkOf = { '--accent-ink': colors.accent, '--ok-ink': colors.success, '--warn-ink': colors.warning, '--bad-ink': colors.danger, '--muted-ink': colors.muted };
    for (let i = 1; i <= 8; i++) inkOf['--chip-' + i + '-ink'] = colors['chip' + i];
    for (const [name, bg] of Object.entries(inkOf)) out[name] = inkFor(bg);
    out['--ui-font'] = ((appearance && appearance.uiFontSize) || LIMITS.uiFont[2]) + 'px';
    return out;
  }

  /** xterm.js theme from the resolved colors; ANSI palette adapts to light/dark terminal backgrounds. */
  function termTheme(colors) {
    const light = luminance(colors.termBg) > 0.4;
    const ansi = light ? {
      black: '#2b2b33', white: '#8a8a96', blue: '#2f4fd0', magenta: '#8a35b8', cyan: '#0a7390',
      brightBlack: '#5a5a66', brightWhite: '#1d1d22', brightBlue: '#3b5bdb', brightMagenta: '#a64bd1', brightCyan: '#0e86a8',
    } : {
      black: '#1b1b1d', white: '#d6d6dc', blue: '#7aa2f7', magenta: '#c9a0ff', cyan: '#8fd3ff',
      brightBlack: '#6c6c74', brightWhite: '#ffffff', brightBlue: '#9db8ff', brightMagenta: '#dcbfff', brightCyan: '#b3e5ff',
    };
    const [ar, ag, ab] = hexToRgb(colors.termCursor);
    const toward = light ? '#000000' : '#ffffff';
    return {
      background: colors.termBg, foreground: colors.termFg, cursor: colors.termCursor, cursorAccent: colors.termBg,
      selectionBackground: `rgba(${ar},${ag},${ab},0.35)`,
      red: colors.danger, green: colors.success, yellow: colors.warning,
      brightRed: mix(colors.danger, toward, 0.2), brightGreen: mix(colors.success, toward, 0.2), brightYellow: mix(colors.warning, toward, 0.2),
      ...ansi,
    };
  }

  const api = {
    KEYS, LABELS, CSS_VAR, PRESETS, DEFAULT_PRESET, LIMITS, isHex, normHex, resolveColors, sanitizeAppearance,
    contrast, luminance, inkFor, hsvToHex, hexToHsv, cssVars, termTheme, mix,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Theme = api;
})(typeof window !== 'undefined' ? window : globalThis);
