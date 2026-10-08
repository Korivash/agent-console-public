'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { parseModelTable, buildConfig, launchArgs, loadConfig, migrateOwnerConfig } = require('../src/shared/config');

const PS = `
# ---- model table ----
$Models = @{
  'Agent One' = 'model-a'
  'Agent Two' = 'model-b'
}
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
`;

test('parseModelTable reads the open-agent.ps1 hashtable', () => {
  assert.deepEqual(parseModelTable(PS), [
    { name: 'Agent One', model: 'model-a' }, { name: 'Agent Two', model: 'model-b' },
  ]);
  assert.deepEqual(parseModelTable('nothing here'), []);
});

test('buildConfig defaults to the ps1 table and fills folders/args', () => {
  const cfg = buildConfig({ agentsRoot: 'C:\\agents', claudeExe: 'C:\\bin\\claude.exe', permissionMode: 'auto', agents: [] }, PS);
  assert.equal(cfg.agents.length, 2);
  const agent = cfg.agents[0];
  assert.equal(agent.name, 'Agent One');
  assert.equal(agent.cwd, path.join('C:\\agents', 'Agent One'));
  assert.equal(agent.exe, 'C:\\bin\\claude.exe');
  assert.deepEqual(agent.args, ['--model', 'model-a', '--permission-mode', 'auto']);
  assert.equal(cfg.hub.refreshMs, 30000);
});

test('buildConfig: explicit agents win over the script, extraAgents append, duplicates drop', () => {
  const cfg = buildConfig({
    agents: [{ name: 'Nova', model: 'opus', cwd: 'D:\\nova' }],
    extraAgents: [{ name: 'Vega' }, { name: 'nova', model: 'haiku' }],
  }, PS);
  assert.deepEqual(cfg.agents.map((a) => a.name), ['Nova', 'Vega']);
  assert.equal(cfg.agents[0].cwd, 'D:\\nova');
  assert.equal(cfg.agents[1].model, '');
});

test('launchArgs adds --continue once', () => {
  const a = { args: ['--model', 'sonnet'] };
  assert.deepEqual(launchArgs(a), ['--model', 'sonnet']);
  assert.deepEqual(launchArgs(a, { continue: true }), ['--model', 'sonnet', '--continue']);
  assert.deepEqual(launchArgs({ args: ['--continue'] }, { continue: true }), ['--continue']);
});

test('loadConfig tolerates a missing config file and script', () => {
  const cfg = loadConfig(path.join(__dirname, 'does-not-exist.json'));
  assert.ok(Array.isArray(cfg.agents));
});

test('first launch migrates an old owner roster only when prior owner state exists', () => {
  const fs = require('fs');
  const os = require('os');
  const { migrateOwnerConfig } = require('../src/shared/config');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-console-migrate-'));
  try {
    const appData = path.join(root, 'appdata'), config = path.join(appData, 'config.json');
    const folders = path.join(root, 'agents'), settings = path.join(root, 'userData', 'settings.json');
    const profile = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'profiles', 'example-owner.json'), 'utf8'));
    const rosterPath = path.join(root, 'crew-agents.json');
    fs.writeFileSync(rosterPath, JSON.stringify({ agents: [
      { id: 'pipeline-tester', name: 'Pipeline Tester', department: 'ENGINEERING', adapter: 'codex-worktree', model: 'codex' },
    ] }));
    profile.hub.crewAgents = rosterPath;
    const profilePath = path.join(root, 'owner.json');
    fs.writeFileSync(profilePath, JSON.stringify(profile));
    fs.mkdirSync(folders);
    fs.mkdirSync(path.dirname(settings), { recursive: true });
    fs.writeFileSync(settings, JSON.stringify({ autoStart: [], split: { mode: 1, agents: [] } }));
    assert.equal(migrateOwnerConfig({ configPath: config, profilePath, agentsRoot: folders, settingsPath: settings }), true);
    const cfg = loadConfig(config);
    const owner = cfg.agents.find((a) => a.name === 'Korivash');
    assert.ok(owner);
    assert.equal(owner.model, 'opus');
    assert.deepEqual(owner.args, ['--model', 'opus', '--permission-mode', 'auto']);
    assert.equal(owner.cwd, 'C:/work');
    assert.equal(owner.color, '#d97757');
    assert.equal(owner.group, 'Lead');
    assert.ok(cfg.agents.length > 1, 'the owner open-agent.ps1 model table remains active');
    assert.deepEqual(cfg.plugins, { crewBoard: true, hubActivity: true, pipelineBrain: true, controlEndpoint: true, guardian: true });
    assert.equal(cfg.hub.crewTool, 'C:\\work\\team-hub\\tools\\crew.mjs');
    assert.equal(cfg.hub.crewAgents, rosterPath);
    assert.equal(cfg.hub.hubAgents, 'C:\\work\\ops\\hub\\agents.json');
    assert.equal(cfg.hub.hubStatus, 'C:\\work\\ops\\hub\\status.json');
    assert.equal(cfg.paths.runsRoot, 'C:\\work\\team-hub-wt\\.crew-runs');
    assert.equal(cfg.paths.loopLog, 'C:\\work\\pipeline\\data\\loop.log');
    assert.equal(cfg.control.filePath, 'C:\\work\\ops\\agent-console-control.json');
    assert.equal(cfg.controlFile, 'C:\\work\\ops\\agent-console-control.json');
    assert.deepEqual(cfg.pipeline.map((a) => a.name), ['Pipeline Tester']);
    assert.equal(migrateOwnerConfig({ configPath: config, profilePath, agentsRoot: folders, settingsPath: settings }), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('owner migration requires legacy settings shape, agents folder, and checkout profile', () => {
  const fs = require('fs');
  const os = require('os');
  const { migrateOwnerConfig } = require('../src/shared/config');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-console-migration-gates-'));
  try {
    const configPath = path.join(root, 'appdata', 'config.json');
    const settingsPath = path.join(root, 'userData', 'settings.json');
    const agentsRoot = path.join(root, 'agents');
    const profilePath = path.join(root, 'profiles', 'example-owner.json');
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
    fs.mkdirSync(agentsRoot);
    fs.mkdirSync(path.dirname(profilePath));
    fs.writeFileSync(profilePath, JSON.stringify({ agents: [] }));
    const attempt = () => migrateOwnerConfig({ configPath, settingsPath, agentsRoot, profilePath });
    // A settings file alone is insufficient, even with the right schema.
    fs.writeFileSync(settingsPath, JSON.stringify({ autoStart: [], split: { mode: 1, agents: [] } }));
    assert.equal(attempt(), true);
    fs.rmSync(configPath);
    // Wrong settings shape, missing folders, or missing profile all fail closed.
    fs.writeFileSync(settingsPath, JSON.stringify({ unrelated: true }));
    assert.equal(attempt(), false);
    fs.writeFileSync(settingsPath, JSON.stringify({ autoStart: [], split: { mode: 1, agents: [] } }));
    fs.rmSync(agentsRoot, { recursive: true });
    assert.equal(attempt(), false);
    fs.mkdirSync(agentsRoot);
    fs.rmSync(profilePath);
    assert.equal(attempt(), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('owner migration appends new owner-profile agents to existing live config without replacing local agents', () => {
  const fs = require('fs'); const os = require('os'); const path = require('path');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-owner-append-'));
  try {
    const configPath = path.join(root, 'config.json'), profilePath = path.join(root, 'owner.json');
    fs.writeFileSync(configPath, JSON.stringify({ agentsRoot: 'C:/agents', agents: [{ name: 'Local' }], extraAgents: [{ name: 'Korivash' }], marker: true }));
    fs.writeFileSync(profilePath, JSON.stringify({ agentsRoot: 'C:/agents', extraAgents: [{ name: 'Korivash' }, { name: 'Gemini', provider: 'Gemini' }] }));
    assert.equal(migrateOwnerConfig({ configPath, profilePath }), true);
    const live = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    assert.deepEqual(live.extraAgents.map((a) => a.name), ['Korivash', 'Gemini']);
    assert.equal(live.agents[0].name, 'Local'); assert.equal(live.marker, true);
    assert.equal(migrateOwnerConfig({ configPath, profilePath }), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('packaged build file allowlist excludes owner profiles', () => {
  const build = require('../package.json').build;
  assert.ok(Array.isArray(build.files));
  assert.ok(!build.files.some((entry) => entry.toLowerCase().includes('profiles')));
});

test('the generic example config has three different providers and disabled optional plugins', () => {
  const cfg = loadConfig(path.join(__dirname, '..', 'config', 'example.json'));
  assert.equal(cfg.agents.length, 3);
  assert.deepEqual(cfg.agents.map((a) => a.provider), ['Claude Code', 'Codex', 'Gemini']);
  assert.ok(Object.values(cfg.plugins).every((enabled) => enabled === false));
});

test('needsFreshStart: only a failed --continue with nothing to resume', () => {
  const { needsFreshStart } = require('../src/shared/config');
  const msg = '\x1b[>4mNo conversation found to continue\x1b[>4m';
  assert.equal(needsFreshStart({ continue: true }, 1, msg), true);
  assert.equal(needsFreshStart({ continue: false }, 1, msg), false);
  assert.equal(needsFreshStart({ continue: true }, 0, msg), false);
  assert.equal(needsFreshStart({ continue: true }, 1, 'some other crash'), false);
});

test('buildConfig: an explicit group (Lead) wins over the roster department', () => {
  const { buildConfig } = require('../src/shared/config');
  const cfg = buildConfig({ extraAgents: [{ name: 'Team Lead', model: 'model-a', crewId: 'lead', group: 'Lead' }] }, '',
    [{ id: 'lead', name: 'Team Lead', department: 'MANAGEMENT' }]);
  assert.equal(cfg.agents.find((a) => a.name === 'Team Lead').group, 'Lead');
});

test('launchArgs: every start (fresh or resume) sends the startup prompt; opted-out agents do not', () => {
  const { buildConfig, launchArgs } = require('../src/shared/config');
  const P = 'Read Your .MD Files and Start your task';
  const cfg = buildConfig({ startupPrompt: P, extraAgents: [{ name: 'Agent One', model: 'model-a' }, { name: 'Agent Two', model: 'model-b', startupPrompt: '' }] }, '', []);
  const one = cfg.agents.find((a) => a.name === 'Agent One'), two = cfg.agents.find((a) => a.name === 'Agent Two');
  assert.deepEqual(launchArgs(one), ['--model', 'model-a', P]);
  assert.deepEqual(launchArgs(one, { continue: true }), ['--model', 'model-a', '--continue', P]);
  assert.deepEqual(launchArgs(one, { shift: false }), ['--model', 'model-a']);
  assert.deepEqual(launchArgs(two), ['--model', 'model-b']);
});

test('without any roster, agents get no group (generic installs show one plain list); with a roster, unmatched agents keep the catch-all', () => {
  const agents = [{ name: 'Solo', model: 'sonnet', cwd: 'D:\\solo' }, { name: 'Dept', model: 'sonnet', cwd: 'D:\\dept' }];
  const none = buildConfig({ agents }, '', []);
  assert.deepEqual(none.agents.map((a) => a.group), ['', '']);
  const withRoster = buildConfig({ agents }, '', [{ id: 'dept', name: 'Dept', department: 'ENGINEERING' }]);
  assert.equal(withRoster.agents.find((a) => a.name === 'Solo').group, 'Ops/Research');
  assert.equal(withRoster.agents.find((a) => a.name === 'Dept').group, 'Engineering');
});
