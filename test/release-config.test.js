'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { DEFAULTS } = require('../src/shared/config');

test('shipped config defaults have no machine paths and integrations are opt-in', () => {
  assert.ok(Object.values(DEFAULTS.paths).every((value) => value === ''));
  assert.ok(Object.values(DEFAULTS.hub).filter((value) => typeof value === 'string').every((value) => value === ''));
  assert.ok(Object.values(DEFAULTS.plugins).every((enabled) => enabled === false));
  const sample = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config', 'example.json'), 'utf8'));
  assert.equal(sample.agents.length, 3);
  assert.deepEqual(sample.agents.map((agent) => agent.provider), ['Claude Code', 'Codex', 'Gemini']);
  assert.ok(Object.values(sample.plugins).every((enabled) => enabled === false));
});
