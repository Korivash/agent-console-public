'use strict';
(function (root) {
// Terminal grid layouts (1, 2, 2x2, 3x2, 3x3), focus mode and per-profile persistence. Pure functions:
// the renderer applies them to the DOM, main stores the result in settings.json. Nothing here spawns
// or touches a PTY: a layout change only moves existing terminal wrappers between panes.

const LAYOUTS = { 1: { cols: 1, rows: 1 }, 2: { cols: 2, rows: 1 }, 4: { cols: 2, rows: 2 }, 6: { cols: 3, rows: 2 }, 9: { cols: 3, rows: 3 } };
const MODES = Object.keys(LAYOUTS).map(Number);
const MAX_PANES = 9;

function normalizeMode(mode) { const m = Number(mode); return MODES.includes(m) ? m : 1; }

/** { mode, agents[9], focus } from any stored/legacy shape ({ mode, agents } of length 4 included). */
function normalizeSplit(raw) {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const list = Array.isArray(r.agents) ? r.agents : [];
  const agents = [];
  for (let i = 0; i < MAX_PANES; i++) { const v = list[i]; agents.push(typeof v === 'string' && v.trim() ? v : null); }
  return { mode: normalizeMode(r.mode), agents, focus: r.focus === true };
}

/** Fill empty panes (up to `mode`) with the selected agent first, then the remaining names in order; no duplicates. */
function fillPanes(agents, mode, selected, names) {
  const out = normalizeSplit({ agents }).agents;
  const m = normalizeMode(mode);
  const used = new Set(out.slice(0, m).filter(Boolean));
  const order = [selected, ...(names || [])].filter(Boolean);
  for (let i = 0; i < m; i++) {
    if (out[i]) continue;
    const next = order.find((n) => !used.has(n));
    if (!next) break;
    out[i] = next; used.add(next);
  }
  return out;
}

/** The agent names on screen for a split and the selected agent. Focus mode shows the selected agent alone. */
function visiblePanes(split, selected) {
  const s = normalizeSplit(split);
  if (s.mode === 1 || s.focus) return [selected || null];
  return s.agents.slice(0, s.mode);
}

function swapPanes(agents, i, j) {
  const out = normalizeSplit({ agents }).agents;
  if (!Number.isInteger(i) || !Number.isInteger(j) || i < 0 || j < 0 || i >= MAX_PANES || j >= MAX_PANES || i === j) return out;
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}

/** Put `name` into pane i. If that agent is already in another pane of the visible grid, the two panes swap. */
function assignPane(agents, i, name, mode) {
  const out = normalizeSplit({ agents }).agents;
  if (!Number.isInteger(i) || i < 0 || i >= MAX_PANES) return out;
  const m = normalizeMode(mode || MAX_PANES);
  const other = name ? out.slice(0, m).indexOf(name) : -1;
  if (other >= 0 && other !== i) out[other] = out[i];
  out[i] = name || null;
  return out;
}

/** Drop agents that no longer exist (Manage agents removed them). */
function pruneAgents(agents, known) {
  const keep = new Set(known || []);
  return normalizeSplit({ agents }).agents.map((n) => (n && keep.has(n) ? n : null));
}

/** Layouts are remembered per config profile: the key is the normalized config path. */
function profileKey(configPath) {
  return String(configPath || 'default').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}
function splitForProfile(settings, key) {
  const s = settings && typeof settings === 'object' ? settings : {};
  const byProfile = s.layouts && typeof s.layouts === 'object' && !Array.isArray(s.layouts) ? s.layouts : {};
  return normalizeSplit(byProfile[profileKey(key)] || s.split);
}
function withSplit(settings, key, split) {
  const s = { ...(settings && typeof settings === 'object' ? settings : {}) };
  const norm = normalizeSplit(split);
  const layouts = s.layouts && typeof s.layouts === 'object' && !Array.isArray(s.layouts) ? { ...s.layouts } : {};
  layouts[profileKey(key)] = norm;
  s.layouts = layouts;
  s.split = norm; // legacy mirror for older builds reading settings.split
  return s;
}

/** Keyboard: Ctrl+Alt+<n> picks a layout, Ctrl+<n> jumps to pane n, Ctrl+Shift+F toggles focus. */
function shortcutFor(ev) {
  const key = String(ev.key || '');
  if (ev.ctrlKey && ev.altKey && !ev.shiftKey && /^[1-9]$/.test(key)) { const m = Number(key); return MODES.includes(m) ? { type: 'mode', mode: m } : null; }
  if (ev.ctrlKey && !ev.altKey && !ev.shiftKey && /^[1-9]$/.test(key)) return { type: 'pane', index: Number(key) - 1 };
  if (ev.ctrlKey && ev.shiftKey && !ev.altKey && key.toLowerCase() === 'f') return { type: 'focus' };
  return null;
}

const api = { LAYOUTS, MODES, MAX_PANES, normalizeMode, normalizeSplit, fillPanes, visiblePanes, swapPanes, assignPane, pruneAgents, profileKey, splitForProfile, withSplit, shortcutFor };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Layout = api;
})(typeof window !== 'undefined' ? window : globalThis);
