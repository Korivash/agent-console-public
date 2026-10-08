'use strict';
const test = require('node:test');
const assert = require('node:assert');
const T = require('../src/shared/theme');

test('every preset defines every key as 6-digit hex', () => {
  for (const [id, p] of Object.entries(T.PRESETS)) for (const k of T.KEYS) assert.ok(T.isHex(p.colors[k]), `${id}.${k}`);
});
test('five additional named presets are available', () => {
  for (const id of ['dracula', 'nord', 'solarizedDark', 'catppuccin', 'highContrast']) assert.ok(T.PRESETS[id], id);
});
test('isHex accepts only #rrggbb', () => {
  assert.ok(T.isHex('#aBc123'));
  for (const bad of ['red', '#fff', '#12345', '#1234567', 'url(x)', '#gggggg', '', null, 5, '#abc123; x']) assert.ok(!T.isHex(bad), String(bad));
});
test('sanitizeAppearance: defaults, invalid values dropped, overrides kept', () => {
  assert.deepStrictEqual(T.sanitizeAppearance(null), { preset: 'midnight', colors: {}, uiFontSize: 14, termFontSize: 14 });
  assert.deepStrictEqual(T.sanitizeAppearance('garbage'), T.sanitizeAppearance(undefined));
  const a = T.sanitizeAppearance({ preset: 'nope', colors: { accent: '#00FF00', bg: 'red', text: 'url(javascript:1)', bogus: '#000000' }, uiFontSize: 99, termFontSize: 'x' });
  assert.strictEqual(a.preset, 'midnight');
  assert.deepStrictEqual(a.colors, { accent: '#00ff00' });
  assert.strictEqual(a.uiFontSize, 20);
  assert.strictEqual(a.termFontSize, 14);
});
test('sanitizeAppearance: prototype-ish preset names rejected; legacy fontSize migrates', () => {
  assert.strictEqual(T.sanitizeAppearance({ preset: '__proto__' }).preset, 'midnight');
  assert.strictEqual(T.sanitizeAppearance({ preset: 'constructor' }).preset, 'midnight');
  assert.strictEqual(T.sanitizeAppearance({}, 18).termFontSize, 18);
  assert.strictEqual(T.sanitizeAppearance({}, 2).termFontSize, 10);
});
test('overrides equal to the preset color are not stored', () => {
  const a = T.sanitizeAppearance({ preset: 'sakura', colors: { accent: T.PRESETS.sakura.colors.accent, bg: '#ffffff' } });
  assert.deepStrictEqual(a.colors, { bg: '#ffffff' });
});
test('resolveColors merges preset + overrides and ignores bad entries', () => {
  const c = T.resolveColors('forest', { accent: '#112233', text: 'nope' });
  assert.strictEqual(c.accent, '#112233');
  assert.strictEqual(c.text, T.PRESETS.forest.colors.text);
  assert.strictEqual(T.resolveColors('missing', {}).bg, T.PRESETS.midnight.colors.bg);
});
test('hsv <-> hex round trip', () => {
  for (const hex of ['#d97757', '#00e5ff', '#ffffff', '#000000', '#5fb57a']) {
    const { h, s, v } = T.hexToHsv(hex);
    assert.strictEqual(T.hsvToHex(h, s, v), hex);
  }
});
test('cssVars covers every key plus inks and font', () => {
  const v = T.cssVars(T.resolveColors('midnight'), { uiFontSize: 16 });
  for (const k of T.KEYS) assert.strictEqual(v[T.CSS_VAR[k]], T.PRESETS.midnight.colors[k]);
  assert.strictEqual(v['--ui-font'], '16px');
  assert.ok(v['--chip-3-ink'] && v['--accent-ink']);
});
test('presets keep text readable (WCAG AA)', () => {
  for (const [id, p] of Object.entries(T.PRESETS)) {
    const c = p.colors; const v = T.cssVars(c, null);
    const chk = (a, b, min, what) => assert.ok(T.contrast(a, b) >= min, `${id}: ${what} ${T.contrast(a, b).toFixed(2)}`);
    chk(c.text, c.bg, 7, 'text/bg'); chk(c.text, c.panel, 7, 'text/panel'); chk(c.text, c.panel2, 7, 'text/panel2');
    chk(c.muted, c.bg, 4.5, 'muted/bg'); chk(c.muted, c.panel, 4.5, 'muted/panel'); chk(c.muted, c.termBg, 4.5, 'muted/termBg');
    chk(c.termFg, c.termBg, 7, 'termFg/termBg'); chk(c.text, c.termBg, 7, 'text/termBg');
    chk(c.accent, c.bg, 3, 'accent/bg'); chk(c.accent, c.panel, 3, 'accent/panel');
    for (const k of ['success', 'warning', 'danger']) { chk(c[k], c.panel, 4.5, k + '/panel'); chk(c[k], c.termBg, 4.5, k + '/termBg'); }
    chk(v['--accent-ink'], c.accent, 4.5, 'accent ink');
    for (let i = 1; i <= 8; i++) { chk(v['--chip-' + i + '-ink'], c['chip' + i], 4.5, 'chip ink ' + i); chk(c['chip' + i], c.termBg, 3, 'chip/termBg ' + i); }
  }
});
test('termTheme maps colors and picks a light/dark ANSI palette', () => {
  const dark = T.termTheme(T.PRESETS.midnight.colors);
  assert.strictEqual(dark.background, '#151517'); assert.strictEqual(dark.cursor, '#d97757'); assert.strictEqual(dark.white, '#d6d6dc');
  const light = T.termTheme(T.PRESETS.light.colors);
  assert.notStrictEqual(light.white, dark.white);
  assert.match(light.selectionBackground, /^rgba\(\d+,\d+,\d+,0\.35\)$/);
});
