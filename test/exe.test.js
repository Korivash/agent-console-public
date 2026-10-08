'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { resolveExe, pathExts } = require('../src/shared/exe');

const env = { PATH: ['C:\\tools', 'C:\\Users\\me\\AppData\\Roaming\\npm'].join(path.delimiter), PATHEXT: '.COM;.EXE;.BAT;.CMD' };
const present = new Set(['C:\\Users\\me\\AppData\\Roaming\\npm\\codex.cmd', 'C:\\tools\\claude.exe', 'C:\\tools\\gemini.cmd', 'C:\\tools\\gemini.exe', 'D:\\bin\\agy.exe']);
const lower = new Set([...present].map((p) => p.toLowerCase()));
const exists = (p) => lower.has(String(p).toLowerCase()); // NTFS is case-insensitive

test('bare npm shims resolve to their .cmd file on PATH', () => {
  assert.deepEqual(resolveExe('codex', env, exists), { file: 'C:\\Users\\me\\AppData\\Roaming\\npm\\codex.CMD', found: true });
});
test('real executables win over batch shims in the same folder', () => {
  assert.equal(resolveExe('gemini', env, exists).file, 'C:\\tools\\gemini.EXE');
  assert.deepEqual(pathExts(env).slice(0, 2), ['.COM', '.EXE']);
});
test('explicit extension and absolute paths are kept; a missing command is returned unchanged', () => {
  assert.deepEqual(resolveExe('claude.exe', env, exists), { file: 'C:\\tools\\claude.exe', found: true });
  assert.deepEqual(resolveExe('D:\\bin\\agy', env, exists), { file: 'D:\\bin\\agy.EXE', found: true });
  assert.deepEqual(resolveExe('D:\\bin\\agy.exe', env, exists), { file: 'D:\\bin\\agy.exe', found: true });
  assert.deepEqual(resolveExe('nope', env, exists), { file: 'nope', found: false });
  assert.deepEqual(resolveExe('', env, exists), { file: '', found: false });
});
test('PATHEXT falls back to the Windows defaults', () => {
  assert.deepEqual(pathExts({}), ['.COM', '.EXE', '.BAT', '.CMD']);
});
