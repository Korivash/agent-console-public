'use strict';
/* global Theme */
// Appearance settings: applies a theme to the page (CSS variables) and to terminals (via a callback),
// and drives the Settings > Appearance editor (presets, canvas color wheel, hex, font sliders).
// Local only; no network. Works on a draft so Cancel restores the saved look.
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const T = Theme;
  let saved = T.sanitizeAppearance(null);   // what is persisted
  let draft = saved;                        // what the editor currently shows
  let onApply = () => {};
  let selKey = 'accent';
  let hsv = { h: 0, s: 0, v: 1 };

  const colorsOf = (a) => T.resolveColors(a.preset, a.colors);
  function apply(a) {
    const colors = colorsOf(a);
    const root = document.documentElement.style;
    for (const [k, v] of Object.entries(T.cssVars(colors, a))) root.setProperty(k, v);
    onApply({ appearance: a, colors, termTheme: T.termTheme(colors), termFontSize: a.termFontSize });
  }

  // ---- wheel ----
  const wheel = () => $('#wheel');
  function drawWheel() {
    const c = wheel(); if (!c) return;
    const ctx = c.getContext('2d'); const n = c.width; const r = n / 2;
    const img = ctx.createImageData(n, n);
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const dx = x + 0.5 - r, dy = y + 0.5 - r; const d = Math.hypot(dx, dy); const i = (y * n + x) * 4;
        if (d > r) { img.data[i + 3] = 0; continue; }
        const h = (Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360;
        const hex = T.hsvToHex(h, Math.min(1, d / (r - 1)), hsv.v);
        img.data[i] = parseInt(hex.slice(1, 3), 16); img.data[i + 1] = parseInt(hex.slice(3, 5), 16); img.data[i + 2] = parseInt(hex.slice(5, 7), 16); img.data[i + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    const ang = hsv.h * Math.PI / 180; const px = r + Math.cos(ang) * hsv.s * (r - 1), py = r + Math.sin(ang) * hsv.s * (r - 1);
    ctx.beginPath(); ctx.arc(px, py, 6, 0, Math.PI * 2); ctx.lineWidth = 2; ctx.strokeStyle = '#fff'; ctx.stroke();
    ctx.beginPath(); ctx.arc(px, py, 7.5, 0, Math.PI * 2); ctx.lineWidth = 1; ctx.strokeStyle = '#000'; ctx.stroke();
  }

  // ---- editing ----
  function setColor(key, hex) {
    const base = T.PRESETS[draft.preset].colors[key];
    const colors = { ...draft.colors };
    if (hex === base) delete colors[key]; else colors[key] = hex;
    draft = { ...draft, colors };
    apply(draft); renderList(); syncPicker(false);
  }
  const curHex = () => colorsOf(draft)[selKey];
  function syncPicker(updateHsv = true) {
    const hex = curHex();
    if (updateHsv) { const h = T.hexToHsv(hex); hsv = { h: h.s === 0 || h.v === 0 ? hsv.h : h.h, s: h.s, v: h.v }; }
    $('#picked-name').textContent = T.LABELS[selKey];
    const hi = $('#hex-input'); if (document.activeElement !== hi) hi.value = hex; hi.classList.remove('bad');
    $('#val-slider').value = Math.round(hsv.v * 100);
    drawWheel(); contrastNote();
  }
  const PAIRS = { text: 'bg', muted: 'panel', accent: 'bg', termFg: 'termBg', termCursor: 'termBg', success: 'panel', warning: 'panel', danger: 'panel', border: 'bg' };
  function contrastNote() {
    const c = colorsOf(draft); const el = $('#contrast-note');
    let a = selKey, b = PAIRS[selKey];
    if (!b) { const rev = Object.entries(PAIRS).find(([, v]) => v === selKey); if (rev) { b = a; a = rev[0]; } }
    if (!b) { a = selKey; b = 'bg'; if (/^chip/.test(selKey)) b = 'termBg'; }
    const ratio = T.contrast(c[a], c[b]);
    const need = a === 'border' ? 1.3 : 4.5;
    el.textContent = `Contrast ${T.LABELS[a].toLowerCase()} on ${T.LABELS[b].toLowerCase()}: ${ratio.toFixed(1)}:1${ratio < need && a !== 'border' ? ' - hard to read' : ''}`;
    el.classList.toggle('low', ratio < need && a !== 'border');
  }
  function renderList() {
    const list = $('#var-list'); const c = colorsOf(draft); list.innerHTML = '';
    for (const k of T.KEYS) {
      const row = document.createElement('div');
      row.className = 'var-row' + (k === selKey ? ' sel' : '') + (draft.colors[k] ? ' edited' : '');
      row.dataset.key = k;
      row.innerHTML = '<span class="sw"></span><span class="nm"></span><span class="hx"></span>';
      row.firstChild.style.background = c[k]; row.children[1].textContent = T.LABELS[k]; row.children[2].textContent = c[k];
      list.appendChild(row);
    }
    for (const b of document.querySelectorAll('#preset-list button')) b.classList.toggle('on', b.dataset.preset === draft.preset);
  }
  function renderPresets() {
    const box = $('#preset-list'); box.innerHTML = '';
    for (const [id, p] of Object.entries(T.PRESETS)) {
      const b = document.createElement('button'); b.type = 'button'; b.dataset.preset = id;
      b.innerHTML = '<span class="sw"></span><span></span>'; b.firstChild.style.background = p.colors.accent; b.lastChild.textContent = p.label;
      box.appendChild(b);
    }
  }
  function wireOnce() {
    $('#preset-list').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-preset]'); if (!b) return;
      draft = { ...draft, preset: b.dataset.preset, colors: {} }; apply(draft); renderList(); syncPicker();
    });
    $('#var-list').addEventListener('click', (e) => { const r = e.target.closest('.var-row'); if (!r) return; selKey = r.dataset.key; renderList(); syncPicker(); });
    $('#btn-reset-preset').addEventListener('click', () => { draft = { ...draft, colors: {} }; apply(draft); renderList(); syncPicker(); });
    const fromWheel = (e) => {
      const c = wheel(); const rect = c.getBoundingClientRect(); const r = c.width / 2; const k = c.width / rect.width;
      const dx = (e.clientX - rect.left) * k - r, dy = (e.clientY - rect.top) * k - r;
      hsv = { h: (Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360, s: Math.min(1, Math.hypot(dx, dy) / (r - 1)), v: hsv.v };
      setColor(selKey, T.hsvToHex(hsv.h, hsv.s, hsv.v));
    };
    let drag = false;
    wheel().addEventListener('pointerdown', (e) => { drag = true; wheel().setPointerCapture(e.pointerId); fromWheel(e); });
    wheel().addEventListener('pointermove', (e) => { if (drag) fromWheel(e); });
    wheel().addEventListener('pointerup', () => { drag = false; });
    $('#val-slider').addEventListener('input', (e) => { hsv.v = Number(e.target.value) / 100; setColor(selKey, T.hsvToHex(hsv.h, hsv.s, hsv.v)); });
    $('#hex-input').addEventListener('input', (e) => {
      let v = e.target.value.trim(); if (v && v[0] !== '#') v = '#' + v;
      if (T.isHex(v)) { const n = T.normHex(v); const h = T.hexToHsv(n); hsv = { h: h.s === 0 || h.v === 0 ? hsv.h : h.h, s: h.s, v: h.v }; setColor(selKey, n); } else e.target.classList.add('bad');
    });
    $('#opt-ui-font').addEventListener('input', (e) => { draft = { ...draft, uiFontSize: Number(e.target.value) }; $('#out-ui-font').textContent = e.target.value; apply(draft); });
    $('#opt-font').addEventListener('input', (e) => { draft = { ...draft, termFontSize: Number(e.target.value) }; $('#out-font').textContent = e.target.value; apply(draft); });
  }
  let wired = false;
  window.Appearance = {
    /** Called once settings are loaded and whenever the look changes: ({ colors, termTheme, termFontSize }). */
    onApply(fn) { onApply = fn; },
    load(a) { saved = T.sanitizeAppearance(a); draft = saved; apply(saved); },
    current() { return { appearance: saved, colors: colorsOf(saved), termTheme: T.termTheme(colorsOf(saved)), termFontSize: saved.termFontSize }; },
    open() {
      if (!wired) { wireOnce(); wired = true; }
      draft = saved; renderPresets(); renderList(); syncPicker();
      $('#opt-ui-font').value = draft.uiFontSize; $('#out-ui-font').textContent = draft.uiFontSize;
      $('#opt-font').value = draft.termFontSize; $('#out-font').textContent = draft.termFontSize;
    },
    draft() { return draft; },
    importDraft(a) { draft = T.sanitizeAppearance(a); apply(draft); renderList(); syncPicker(); },
    commit(a) { saved = T.sanitizeAppearance(a); draft = saved; apply(saved); },
    revert() { draft = saved; apply(saved); },
    select(key) { selKey = key; renderList(); syncPicker(); },
  };
})();
