'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../src/shared/providers');

test('provider config validates and resolves provider/model pairs', () => {
  const config = P.sanitizeProviders({ providers: [
    { id: 'Claude Code', label: 'Claude Code', exe: 'claude', args: ['--model', '{model}'], models: [{ id: 'sonnet' }, { id: 'opus' }] },
    { id: '__proto__', models: [{ id: 'bad' }] }, { id: 'Empty', models: [] },
  ] });
  assert.equal(config.length, 1);
  assert.deepEqual(P.findModel(config, 'opus'), { provider: 'Claude Code', model: 'opus' });
  assert.equal(P.findModel(config, 'missing'), null);
});

test('repository provider catalog contains requested provider families', () => {
  const config = P.loadProviders(require('node:path').join(__dirname, '..', 'config', 'providers.json'));
  assert.deepEqual(config.map((x) => x.id), ['Claude Code', 'Codex', 'Gemini']);
  assert.ok(config[0].models.some((x) => x.id === 'fable'));
  assert.ok(config[1].models.some((x) => x.id === 'gpt-6-luna'));
});

test('provider ids match the provider names agents use in config.json (model switcher keeps the agent exe)', () => {
  const { loadConfig } = require('../src/shared/config');
  const path = require('node:path');
  const providers = P.loadProviders(path.join(__dirname, '..', 'config', 'providers.json'));
  const cfg = loadConfig(path.join(__dirname, '..', 'config', 'example.json'));
  for (const a of cfg.agents) assert.ok(providers.some((p) => p.id === a.provider), `${a.provider} is a provider id`);
});
