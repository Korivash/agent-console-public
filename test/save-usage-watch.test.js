'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { SAVE_LINE, saveRunningAgents } = require('../src/shared/save-all');
const { readGeminiUsage } = require('../src/shared/usage');
const { watchConfig } = require('../src/main/config-watch');

test('save all sends the exact line only to running terminal agents, including leads', () => {
  const sent = []; const running = new Set(['Korivash', 'Rosa', 'Gemini']);
  const agents = [{ name: 'Korivash' }, { name: 'Rosa' }, { name: 'Idle' }, { name: 'Iris', kind: 'pipeline' }, { name: 'Gemini' }];
  assert.deepEqual(saveRunningAgents(agents, { isRunning: (n) => running.has(n), send: (n, line) => { sent.push([n, line]); return true; } }), ['Korivash', 'Rosa', 'Gemini']);
  assert.ok(sent.every(([, line]) => line === SAVE_LINE));
});

test('Gemini usage parser handles active pause, current calls, missing, and corrupt files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-usage-'));
  const quota = path.join(dir, 'quota.json'), budget = path.join(dir, 'budget.json');
  try {
    const now = Date.parse('2026-10-04T12:00:00Z');
    fs.writeFileSync(quota, JSON.stringify({ pausedUntil: '2026-10-04T17:01:00Z' }));
    fs.writeFileSync(budget, JSON.stringify(['2026-10-04T10:00:00Z', '2026-10-03T23:00:00Z']));
    assert.equal(readGeminiUsage(quota, [budget], now).label, 'Gemini: quota out until 17:01Z · 1 calls today');
    fs.writeFileSync(quota, '{');
    assert.equal(readGeminiUsage(quota, [budget], now).label, 'Gemini: n/a');
    assert.equal(readGeminiUsage(path.join(dir, 'missing'), [], now).status, 'na');
    fs.writeFileSync(quota, JSON.stringify({ pausedUntil: '2026-10-04T11:00:00Z' }));
    assert.equal(readGeminiUsage(quota, [], now).label, 'Gemini: OK');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('config watch debounces changes for 500 ms', () => {
  let callback, timerId = 0; const timers = new Map(); let calls = 0;
  const watcher = watchConfig('unused', () => calls++, {
    watch: (_path, cb) => { callback = cb; return { close() {} }; },
    setTimer: (fn, ms) => { const id = ++timerId; timers.set(id, { fn, ms }); return id; },
    clearTimer: (id) => timers.delete(id),
  });
  callback(); callback();
  assert.equal(timers.size, 1); assert.equal([...timers.values()][0].ms, 500); assert.equal(calls, 0);
  [...timers.values()][0].fn(); assert.equal(calls, 1);
  watcher.close();
});
