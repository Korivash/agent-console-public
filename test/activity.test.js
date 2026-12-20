'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const os = require('os');
const fs = require('fs');
const A = require('../src/shared/activity');
const { buildConfig, DEFAULTS } = require('../src/shared/config');
const { buildAllowlist, isAllowed } = require('../src/shared/paths');
const { ActivityReader } = require('../src/main/activity');

const PS = "$Models = @{\n 'Pax' = 'sonnet'\n 'Builder' = 'sonnet'\n 'Iris' = 'sonnet'\n}\n";
const ROSTER = { agents: [
  { id: 'lead-product', name: 'Pax', department: 'PRODUCT', adapter: 'codex-turn', model: 'codex-default' },
  { id: 'researcher', name: 'Iris', department: 'RESEARCH', adapter: 'gemini-research', model: 'gemini' },
  { id: 'builder', name: 'Astra', department: 'ENGINEERING', adapter: 'codex-worktree', model: 'codex-default' },
  { id: 'sales-research', name: 'Ivy', department: 'SALES', adapter: 'gemini-cli', model: 'gemini' },
  { id: 'sales-lead', name: 'Wren', department: 'SALES', adapter: 'claude-task', model: 'claude-sonnet' },
  { id: 'qa', name: 'QA', department: 'QUALITY', adapter: 'script', model: null },
  { id: 'luna', name: 'Luna', department: 'CREATIVE', adapter: 'manual', model: null },
  { id: 'old', name: 'Gone', department: 'SALES', adapter: 'script', retired: true },
  { id: 'old2', name: 'Gone2', department: 'SALES', status: 'retired' },
] };
const DEPTS = { groups: { SALES: 'Sales' } };

test('config merges the Claude terminal list and the pipeline roster', () => {
  const cfg = buildConfig({ plugins: { pipelineBrain: true }, departments: DEPTS }, PS, ROSTER);
  assert.deepEqual(cfg.agents.map((a) => a.name), ['Pax', 'Builder', 'Iris']);
  // terminal agents matched by name keep a terminal and get roster department/group
  const pax = cfg.agents.find((a) => a.name === 'Pax');
  assert.equal(pax.kind, 'terminal'); assert.equal(pax.group, 'Product'); assert.equal(pax.provider, 'Claude Code');
  assert.equal(cfg.agents.find((a) => a.name === 'Builder').group, 'Ops/Research');
  // pipeline = roster minus terminal names minus retired
  assert.deepEqual(cfg.pipeline.map((a) => a.name), ['Astra', 'Ivy', 'Wren', 'QA', 'Luna']);
  assert.ok(cfg.pipeline.every((a) => a.kind === 'pipeline'));
  assert.equal(cfg.paths.loopLog, DEFAULTS.paths.loopLog);
  // roster as a bare array or missing file both work
  assert.equal(buildConfig({ plugins: { pipelineBrain: true } }, PS, ROSTER.agents).pipeline.length, 5);
  assert.deepEqual(buildConfig({}, PS, null).pipeline, []);
});

test('provider badge, model and group per adapter', () => {
  const by = Object.fromEntries(buildConfig({ plugins: { pipelineBrain: true }, departments: DEPTS }, PS, ROSTER).pipeline.map((a) => [a.name, a]));
  assert.equal(by.Astra.provider, 'Codex'); assert.equal(by.Astra.model, 'codex-default'); assert.equal(by.Astra.group, 'Engineering');
  assert.equal(by.Ivy.provider, 'Gemini'); assert.equal(by.Ivy.group, 'Sales');
  assert.equal(by.Wren.provider, 'Claude'); assert.equal(by.Wren.model, 'sonnet');
  assert.equal(by.QA.provider, 'Code'); assert.equal(by.QA.model, 'code'); assert.equal(by.QA.group, 'Engineering');
  assert.equal(by.Luna.provider, 'Codex·Luna'); assert.equal(by.Luna.group, 'Media');
  assert.equal(A.groupFor('SOCIAL'), 'Media'); assert.equal(A.groupFor('PRODUCT'), 'Product');
  assert.equal(A.groupFor('SALES'), 'Ops/Research'); // not in the defaults
  const custom = A.departmentMap({ groups: { sales: 'Sales' }, fallback: 'Other' });
  assert.equal(A.groupFor('SALES', custom), 'Sales'); assert.equal(A.groupFor('???', custom), 'Other'); assert.equal(A.groupFor('SOCIAL', custom), 'Media');
  assert.equal(A.groupFor('MANAGEMENT'), 'Ops/Research'); assert.equal(A.groupFor('???'), 'Ops/Research');
});

const NOW = Date.parse('2026-10-02T12:00:00Z');
const iso = (msAgo) => new Date(NOW - msAgo).toISOString();

test('pipeline status: running / idle / blocked', () => {
  const T = (state) => ({ id: 'T-1', state, assigned_agent: 'builder' });
  assert.equal(A.pipelineStatus({ tasks: [T('RUNNING')], now: NOW }), 'running');
  assert.equal(A.pipelineStatus({ tasks: [T('READY')], now: NOW }), 'idle');
  assert.equal(A.pipelineStatus({ tasks: [T('COMPLETED')], now: NOW }), 'idle');
  assert.equal(A.pipelineStatus({ tasks: [T('BLOCKED')], now: NOW }), 'blocked');
  assert.equal(A.pipelineStatus({ tasks: [T('BLOCKED'), T('RUNNING')], now: NOW }), 'running');
  // activity within 5 minutes counts as running, older does not
  assert.equal(A.pipelineStatus({ hubEntries: [{ state: 'working', at: iso(2 * 60000) }], now: NOW }), 'running');
  assert.equal(A.pipelineStatus({ hubEntries: [{ state: 'working', at: iso(6 * 60000) }], now: NOW }), 'idle');
  assert.equal(A.pipelineStatus({ hubEntries: [{ state: 'done', at: iso(1000) }], now: NOW }), 'idle');
  assert.equal(A.pipelineStatus({ statusEntry: { status: 'working', updated_at: iso(60000) }, now: NOW }), 'running');
  assert.equal(A.pipelineStatus({ statusEntry: { status: 'idle', updated_at: iso(60000) }, now: NOW }), 'idle');
  assert.equal(A.pipelineStatus({ hubEntries: [{ state: 'failed', at: iso(1000) }], now: NOW }), 'blocked');
});

test('mapPipeline ties tasks, hub activity and status.json to roster ids', () => {
  const agents = buildConfig({ plugins: { pipelineBrain: true } }, PS, ROSTER).pipeline;
  const tasks = [
    { id: 'T-2', state: 'RUNNING', priority: 0, assigned_agent: 'builder', project: 'hub', title: 'x' },
    { id: 'T-1', state: 'COMPLETED', priority: 1, assigned_agent: 'builder', project: 'hub', title: 'old' },
    { id: 'T-3', state: 'BLOCKED', priority: 1, assigned_agent: 'sales-research', project: 'site', title: 'y' },
  ];
  const hub = [{ name: 'Wren', state: 'working', at: iso(60000), activity: 'drafting' }];
  const m = A.mapPipeline(agents, tasks, hub, { qa: { status: 'working', updated_at: iso(1000) } }, NOW);
  assert.equal(m.Astra.pstatus, 'running'); assert.equal(m.Astra.task.id, 'T-2'); assert.equal(m.Astra.taskCount, 2);
  assert.equal(m.Ivy.pstatus, 'blocked');
  assert.equal(m.Wren.pstatus, 'running'); assert.equal(m.Wren.activity.activity, 'drafting');
  assert.equal(m.QA.pstatus, 'running');
  assert.equal(m.Luna.pstatus, 'idle');
});

test('loop.log filtering by agent keyword', () => {
  const log = ['t Orion build rejected', 't Sol scan ok', 't Solution maybe', 't Pax nightly job opened', 't Nimbus obs'].join('\n');
  assert.deepEqual(A.filterLines(log, ['Orion']), ['t Orion build rejected']);
  assert.deepEqual(A.filterLines(log, ['Sol']), ['t Sol scan ok']); // whole word only
  assert.deepEqual(A.filterLines(log, A.loopKeywords({ name: 'Pax' }, { pax: ['Pax', 'nightly'] })), ['t Pax nightly job opened']);
  assert.deepEqual(A.filterLines(log, ['Orion', 'Nimbus'], 1), ['t Nimbus obs']);
  assert.equal(A.loopKeywords({ name: 'Wren' }, { pax: ['Pax'] }), null);
  assert.equal(A.loopKeywords({ name: 'Pax' }), null); // nothing configured
});

test('path allowlist: exact files and roots only, no traversal', () => {
  const p = { ...DEFAULTS.paths, runsRoot: 'C:\\data\\runs', loopLog: 'C:\\data\\loop.log', researchFeed: 'C:\\data\\research', researchRoot: 'C:\\data\\pipeline', hubAgents: 'C:\\integration\\agents.json', hubStatus: 'C:\\integration\\status.json' };
  const al = buildAllowlist(p);
  assert.ok(isAllowed('C:\\integration\\agents.json', al));
  assert.ok(isAllowed('c:/integration/STATUS.json', al));
  assert.ok(isAllowed(p.loopLog, al));
  assert.ok(isAllowed(path.join(p.runsRoot, 'T-1', '1', 'out.md'), al));
  assert.ok(isAllowed(path.join(p.researchFeed, 'notes', 'a.md'), al));
  assert.ok(!isAllowed('C:\\integration\\emergency.json', al));
  assert.ok(!isAllowed('C:\\private\\credentials.txt', al));
  assert.ok(!isAllowed(p.runsRoot + '-evil\\x', al)); // sibling with same prefix
  assert.ok(!isAllowed(path.join(p.runsRoot, '..', '..', 'secret.txt'), al));
  assert.ok(!isAllowed(p.runsRoot, al)); // the directory itself is not a file
  assert.ok(!isAllowed('', al)); assert.ok(!isAllowed(null, al)); assert.ok(!isAllowed('C:\\integration\\agents.json\0.png', al));
});

test('ActivityReader tails at most 64KB and refuses paths outside the allowlist', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-'));
  const runs = path.join(dir, 'runs');
  fs.mkdirSync(path.join(runs, 'T-9', '1'), { recursive: true });
  fs.writeFileSync(path.join(runs, 'T-9', '1', 'out.md'), 'a'.repeat(200 * 1024) + 'END');
  fs.writeFileSync(path.join(dir, 'secret.txt'), 'nope');
  const cfg = buildConfig({ paths: { runsRoot: runs, loopLog: path.join(dir, 'loop.log') } }, PS, ROSTER);
  const r = new ActivityReader(cfg, { rawTasks: [] });
  const t = r.tail(path.join(runs, 'T-9', '1', 'out.md'));
  assert.equal(t.text.length, 64 * 1024); assert.ok(t.text.endsWith('END'));
  assert.equal(r.tail(path.join(dir, 'secret.txt')), null);
  assert.equal(r.tail(path.join(runs, '..', 'secret.txt')), null);
  assert.equal(r.runFiles('..\\..\\x').length, 0); // task id is validated
  assert.equal(r.runFiles('T-9')[0].label, 'T-9/1/out.md');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('shipped default paths are empty until a user configures an integration', () => {
  for (const v of Object.values(DEFAULTS.paths).concat(DEFAULTS.hub.hubStatus)) assert.equal(v, '');
});
