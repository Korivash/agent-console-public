'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../src/shared/layout');

test('normalizeSplit accepts legacy { mode, agents[4] } and fills to 9 panes', () => {
  const s = L.normalizeSplit({ mode: 4, agents: ['Sol', 'Korivash', 'Zuke', 'Thomas'] });
  assert.equal(s.mode, 4);
  assert.equal(s.agents.length, 9);
  assert.deepEqual(s.agents.slice(0, 5), ['Sol', 'Korivash', 'Zuke', 'Thomas', null]);
  assert.equal(s.focus, false);
  assert.deepEqual(L.normalizeSplit(null), { mode: 1, agents: new Array(9).fill(null), focus: false });
  assert.equal(L.normalizeSplit({ mode: 3 }).mode, 1); // unknown mode falls back to one pane
  assert.equal(L.normalizeSplit({ mode: '9', focus: true, agents: ['', 7, 'A'] }).mode, 9);
  assert.deepEqual(L.normalizeSplit({ agents: ['', 7, 'A'] }).agents.slice(0, 3), [null, null, 'A']);
});

test('fillPanes puts the selected agent first, then the others, without duplicates', () => {
  const names = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];
  const filled = L.fillPanes([null, 'C', null, null], 6, 'B', names);
  assert.deepEqual(filled.slice(0, 6), ['B', 'C', 'A', 'D', 'E', 'F']);
  const few = L.fillPanes([], 9, 'A', ['A', 'B']);
  assert.deepEqual(few.slice(0, 3), ['A', 'B', null]); // not enough agents: panes stay empty
});

test('visiblePanes: single pane shows the selection, grids show their panes, focus shows one', () => {
  const split = { mode: 4, agents: ['A', 'B', 'C', 'D', 'E'] };
  assert.deepEqual(L.visiblePanes(split, 'B'), ['A', 'B', 'C', 'D']);
  assert.deepEqual(L.visiblePanes({ ...split, focus: true }, 'B'), ['B']);
  assert.deepEqual(L.visiblePanes({ mode: 1, agents: ['A'] }, 'Z'), ['Z']);
  assert.deepEqual(L.visiblePanes({ mode: 9, agents: ['A'] }, 'A').length, 9);
});

test('swapPanes and assignPane keep one agent per pane', () => {
  const a = ['A', 'B', 'C', 'D'];
  assert.deepEqual(L.swapPanes(a, 0, 3).slice(0, 4), ['D', 'B', 'C', 'A']);
  assert.deepEqual(L.swapPanes(a, 0, 0).slice(0, 4), a);
  assert.deepEqual(L.swapPanes(a, -1, 2).slice(0, 4), a);
  // Dropping B into pane 0 swaps A and B instead of showing B twice.
  assert.deepEqual(L.assignPane(a, 0, 'B', 4).slice(0, 4), ['B', 'A', 'C', 'D']);
  assert.deepEqual(L.assignPane(a, 2, 'Z', 4).slice(0, 4), ['A', 'B', 'Z', 'D']);
  assert.deepEqual(L.assignPane(a, 1, null, 4).slice(0, 4), ['A', null, 'C', 'D']);
  // Agents in panes beyond the visible grid do not count as duplicates.
  assert.deepEqual(L.assignPane(['A', 'B', 'C', 'D', 'E'], 0, 'E', 4).slice(0, 5), ['E', 'B', 'C', 'D', 'E']);
});

test('pruneAgents drops removed agents', () => {
  assert.deepEqual(L.pruneAgents(['A', 'Gone', 'B'], ['A', 'B']).slice(0, 3), ['A', null, 'B']);
});

test('layouts are remembered per config profile and mirrored to the legacy split key', () => {
  const key1 = 'C:\\Users\\x\\AppData\\Roaming\\agent-console\\config.json';
  const key2 = 'D:/profiles/test.json';
  let settings = { split: { mode: 2, agents: ['Old', 'Legacy'] } };
  // No per-profile entry yet: the legacy split is used for every profile.
  assert.equal(L.splitForProfile(settings, key1).mode, 2);
  settings = L.withSplit(settings, key1, { mode: 9, agents: ['A'], focus: true });
  settings = L.withSplit(settings, key2, { mode: 4, agents: ['B'] });
  assert.equal(L.splitForProfile(settings, key1).mode, 9);
  assert.equal(L.splitForProfile(settings, key1).focus, true);
  assert.equal(L.splitForProfile(settings, key2).mode, 4);
  assert.equal(L.splitForProfile(settings, 'E:/other.json').mode, 4); // falls back to the last written split
  assert.equal(L.profileKey('C:\\A\\B.json'), L.profileKey('c:/a/b.json/'));
  assert.deepEqual(Object.keys(settings.layouts).sort(), [L.profileKey(key1), L.profileKey(key2)].sort());
  // Round trip through JSON (settings.json) keeps the shape.
  const again = JSON.parse(JSON.stringify(settings));
  assert.equal(L.splitForProfile(again, key1).agents[0], 'A');
});

test('keyboard shortcuts: Ctrl+Alt+n layouts, Ctrl+n panes, Ctrl+Shift+F focus', () => {
  const ev = (key, mods = {}) => ({ key, ctrlKey: false, altKey: false, shiftKey: false, ...mods });
  assert.deepEqual(L.shortcutFor(ev('4', { ctrlKey: true, altKey: true })), { type: 'mode', mode: 4 });
  assert.equal(L.shortcutFor(ev('3', { ctrlKey: true, altKey: true })), null); // no 3-pane layout
  assert.deepEqual(L.shortcutFor(ev('9', { ctrlKey: true, altKey: true })), { type: 'mode', mode: 9 });
  assert.deepEqual(L.shortcutFor(ev('3', { ctrlKey: true })), { type: 'pane', index: 2 });
  assert.deepEqual(L.shortcutFor(ev('F', { ctrlKey: true, shiftKey: true })), { type: 'focus' });
  assert.equal(L.shortcutFor(ev('f', { ctrlKey: true })), null);
  assert.equal(L.shortcutFor(ev('1')), null);
  assert.equal(L.shortcutFor(ev('1', { ctrlKey: true, shiftKey: true })), null);
});
