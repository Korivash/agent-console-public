'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const G = require('../src/shared/guardian');
const { Guardian, schedFilter } = require('../src/main/guardian');

const MIN = 60 * 1000;
const NOW = Date.parse('2026-10-04T18:00:00Z');

test('evalFileAge: ok / warn / bad by mtime age, missing file is bad', () => {
  const def = { path: 'C:/x/loop.log', staleMin: 10, warnMin: 5 };
  assert.equal(G.evalFileAge(def, { exists: true, mtimeMs: NOW - 1 * MIN }, NOW).status, 'ok');
  assert.equal(G.evalFileAge(def, { exists: true, mtimeMs: NOW - 6 * MIN }, NOW).status, 'warn');
  const bad = G.evalFileAge(def, { exists: true, mtimeMs: NOW - 11 * MIN }, NOW);
  assert.equal(bad.status, 'bad'); assert.equal(bad.age, 11); assert.match(bad.detail, /limit 10 min/);
  assert.equal(G.evalFileAge(def, { exists: false }, NOW).status, 'bad');
  // The Shop conveyor case: last write 2026-10-03 08:08Z, checked a day later with a 2 h limit.
  const conveyor = G.evalFileAge({ path: 'conveyor.log', staleMin: 120 }, { exists: true, mtimeMs: Date.parse('2026-10-03T08:08:42Z') }, NOW);
  assert.equal(conveyor.status, 'bad'); assert.match(conveyor.detail, /1 d/);
  assert.equal(G.evalFileAge({ path: 'x', staleMin: 120 }, { exists: true, mtimeMs: NOW - 61 * MIN }, NOW).status, 'warn'); // default warn = half
});

const MAKE_LOG = `[2026-10-04T09:00:02.6386080-05:00] BEGIN step=make root=C:/x
[2026-10-04T09:01:39.0758528-05:00] END step=make exit=0
[2026-10-04T11:00:03.0042583-05:00] BEGIN step=make root=C:/x
[2026-10-04T11:00:03.5037459-05:00] END step=make exit=0
`;
// PowerShell `*>>` wrote the error text as UTF-16: NUL bytes between the characters.
const POST_LOG = '[2026-10-04T12:30:02.1259050-05:00] BEGIN step=post root=C:/x\n' + 'n\u0000o\u0000d\u0000e\u0000 \u0000:\u0000 \u0000P\u0000o\u0000s\u0000t\u0000 \u0000s\u0000t\u0000o\u0000p\u0000p\u0000e\u0000d\u0000\n\u0000' + '[2026-10-04T12:30:02.9825580-05:00] END step=post exit=1\n';

test('parseMediaLog finds the last END line through UTF-16 noise and detects a run in progress', () => {
  const make = G.parseMediaLog(MAKE_LOG);
  assert.deepEqual(make.last, { at: '2026-10-04T11:00:03.5037459-05:00', step: 'make', exit: 0 });
  assert.equal(make.running, false);
  const post = G.parseMediaLog(POST_LOG);
  assert.equal(post.last.exit, 1);
  assert.equal(G.parseMediaLog(MAKE_LOG + '[2026-10-04T13:00:03-05:00] BEGIN step=make root=C:/x\n').running, true);
  assert.equal(G.parseMediaLog('').last, null);
});

test('evalMediaLogs: failed exit is red, missing log is red only after its due time', () => {
  const def = { steps: [{ name: 'trend', due: '08:30' }, { name: 'make', due: '09:15' }, { name: 'post', due: '12:45' }] };
  const local = new Date(2026, 9, 4, 13, 10).getTime(); // 13:10 local: everything is due
  const r = G.evalMediaLogs(def, { trend: { exists: false }, make: { exists: true, text: MAKE_LOG }, post: { exists: true, text: POST_LOG } }, local);
  assert.equal(r.status, 'bad');
  assert.deepEqual(r.steps.map((s) => [s.step, s.status]), [['trend', 'bad'], ['make', 'ok'], ['post', 'bad']]);
  assert.match(r.detail, /trend, post failed or missing/);
  const early = new Date(2026, 9, 4, 7, 0).getTime(); // 07:00 local: nothing is due yet
  const e = G.evalMediaLogs(def, { trend: { exists: false }, make: { exists: false }, post: { exists: false } }, early);
  assert.equal(e.status, 'ok');
  assert.match(e.steps[0].detail, /not due before 08:30/);
  assert.equal(G.mediaLogName('post', local), 'post-2026-10-04.log');
});

const PM2 = JSON.stringify([
  { name: 'arena-loop', pid: 12084, pm2_env: { status: 'online', restart_time: 84, pm_uptime: NOW - 3 * 3600 * 1000 } },
  { name: 'music-bot', pid: 1, pm2_env: { status: 'online', restart_time: 8, pm_uptime: NOW - MIN } },
  { name: 'support-bot', pid: 0, pm2_env: { status: 'errored', restart_time: 15 } },
]);

test('evalPm2: offline or missing apps are red', () => {
  const list = G.parsePm2(PM2);
  const r = G.evalPm2({ apps: ['support-bot', 'arena-loop', 'music-bot', 'status-page'] }, list, NOW);
  assert.equal(r.status, 'bad');
  assert.deepEqual(r.apps.map((a) => [a.name, a.status]), [['support-bot', 'bad'], ['arena-loop', 'ok'], ['music-bot', 'ok'], ['status-page', 'bad']]);
  assert.match(r.apps[1].detail, /online for 3 h/);
  assert.equal(G.evalPm2({ apps: ['x'] }, null, NOW).status, 'unknown');
  assert.equal(G.parsePm2('not json'), null);
});

const SCHED = JSON.stringify([
  { TaskName: 'Nightly Report', State: 'Running', LastTaskResult: 267009, LastRunTime: '10/2/2026 3:36:15 PM' },
  { TaskName: 'Morning Sync', State: 'Ready', LastTaskResult: 0 },
  { TaskName: 'Nightly-post-1230', State: 'Ready', LastTaskResult: 1 },
  { TaskName: 'Nightly-make-0900', State: 'Ready', LastTaskResult: 0 },
  { TaskName: 'Nightly-trend-0817', State: 'Disabled', LastTaskResult: 0 },
  { TaskName: 'Unrelated', State: 'Ready', LastTaskResult: 5 },
]);

test('evalSchedTasks: running and success are ok, non-zero results and disabled/missing tasks are flagged', () => {
  const list = G.parseSchedTasks(SCHED);
  const r = G.evalSchedTasks({ names: ['Nightly Report', 'Morning Sync', 'Hourly Digest'], prefixes: ['Nightly-'] }, list);
  assert.equal(r.status, 'bad');
  const by = Object.fromEntries(r.tasks.map((t) => [t.name, t.status]));
  assert.equal(by['Nightly Report'], 'ok');
  assert.equal(by['Morning Sync'], 'ok');
  assert.equal(by['Hourly Digest'], 'bad'); // not found
  assert.equal(by['Nightly-post-1230'], 'bad');
  assert.equal(by['Nightly-make-0900'], 'ok');
  assert.equal(by['Nightly-trend-0817'], 'bad'); // disabled
  assert.equal(by.Unrelated, undefined);
  assert.equal(G.evalSchedTasks({ names: ['A'] }, G.parseSchedTasks(JSON.stringify({ TaskName: 'A', State: 'Ready', LastTaskResult: 267011 }))).status, 'warn'); // never run
  assert.equal(G.parseSchedTasks('{{'), null);
});

test('evalHttp: hub responds, a health-json endpoint needs ok + ready, unhealthy clusters warn', () => {
  assert.equal(G.evalHttp({ url: 'http://127.0.0.1:8080/' }, { status: 303, body: '' }).status, 'ok');
  assert.equal(G.evalHttp({ url: 'u' }, { status: 503, body: '' }).status, 'bad');
  assert.equal(G.evalHttp({ url: 'u' }, { error: 'ECONNREFUSED' }).status, 'bad');
  assert.equal(G.evalHttp({ url: 'u' }, null).status, 'unknown');
  const health = (clusters) => JSON.stringify({ ok: true, bot: { ready: true }, clusters });
  assert.equal(G.evalHttp({ url: 'u', expect: 'health-json' }, { status: 200, body: health([{ status: 'healthy' }]) }).status, 'ok');
  const warn = G.evalHttp({ url: 'u', expect: 'health-json' }, { status: 200, body: health([{ status: 'healthy' }, { status: 'restarting' }]) });
  assert.equal(warn.status, 'warn'); assert.match(warn.detail, /1\/2 clusters healthy/);
  assert.equal(G.evalHttp({ url: 'u', expect: 'health-json' }, { status: 200, body: JSON.stringify({ ok: true, bot: { ready: false } }) }).status, 'bad');
  assert.equal(G.evalHttp({ url: 'u', expect: 'health-json' }, { status: 200, body: 'nope' }).status, 'bad');
});

test('evalCrewBoard: READY waiting > 60 min warns, RUNNING without update > 60 min is red', () => {
  const t = (id, state, min) => ({ id, state, assigned_agent: 'builder', updated_at: new Date(NOW - min * MIN).toISOString() });
  const def = { readyWaitMin: 60, runningStaleMin: 60 };
  assert.equal(G.evalCrewBoard(def, [t('T-1', 'READY', 10), t('T-2', 'RUNNING', 20)], NOW).status, 'ok');
  const w = G.evalCrewBoard(def, [t('T-1', 'READY', 61)], NOW);
  assert.equal(w.status, 'warn'); assert.equal(w.items[0].id, 'T-1');
  const b = G.evalCrewBoard(def, [t('T-1', 'READY', 61), t('T-2', 'RUNNING', 90), t('T-3', 'QUEUED', 900)], NOW);
  assert.equal(b.status, 'bad'); assert.equal(b.items.length, 2);
  assert.match(b.detail, /T-2 RUNNING with no update for 1 h 30 min/);
  // `crew.mjs list` rows have no timestamps: the check cannot judge ages and says so.
  assert.equal(G.evalCrewBoard(def, [{ id: 'T-1', state: 'READY' }], NOW).status, 'unknown');
  assert.equal(G.evalCrewBoard(def, null, NOW).status, 'unknown');
});

test('agentPaneState: asleep only with an open task and silence beyond the limit', () => {
  const base = { running: true, status: 'idle', lastOutputAt: NOW - 25 * MIN };
  assert.equal(G.agentPaneState({ ...base, hasTask: true }, NOW, 20).state, 'asleep');
  assert.equal(G.agentPaneState({ ...base, hasTask: true }, NOW, 20).status, 'warn');
  assert.equal(G.agentPaneState({ ...base, hasTask: false }, NOW, 20).state, 'awake'); // no task: quiet is fine
  assert.equal(G.agentPaneState({ ...base, hasTask: true, lastOutputAt: NOW - 5 * MIN }, NOW, 20).state, 'awake');
  assert.equal(G.agentPaneState({ ...base, status: 'working', hasTask: true }, NOW, 20).state, 'asleep'); // status aside, silence counts
  assert.equal(G.agentPaneState({ ...base, status: 'waiting', hasTask: true }, NOW).state, 'needs-you');
  assert.equal(G.agentPaneState({ ...base, status: 'limited' }, NOW).status, 'bad');
  assert.equal(G.agentPaneState({ running: false, hasTask: true }, NOW).status, 'bad');
  assert.equal(G.agentPaneState({ running: false, hasTask: false, exitCode: 0 }, NOW).status, 'warn');
  assert.equal(G.agentPaneState({ running: false, crashLoop: { count: 3, backoffMin: 10 } }, NOW).state, 'crash-loop');
});

test('AutoWake allows one nudge per agent per 30 minutes', () => {
  const aw = new G.AutoWake();
  assert.equal(aw.tryWake('Rosa', NOW), true);
  assert.equal(aw.tryWake('Rosa', NOW + 29 * MIN), false);
  assert.equal(aw.tryWake('Sable', NOW + 1 * MIN), true); // independent per agent
  assert.equal(aw.tryWake('Rosa', NOW + 30 * MIN), true);
  assert.equal(aw.lastWake('Rosa'), NOW + 30 * MIN);
  assert.equal(aw.canWake('Nobody', NOW), true);
});

test('CpuWindow alarms only after 5 continuous minutes above 85%', () => {
  const w = new G.CpuWindow();
  for (let i = 0; i <= 30; i++) w.sample(90, NOW + i * 10000); // 5 min of samples
  assert.equal(w.alarm(NOW + 300000), true);
  const w2 = new G.CpuWindow();
  for (let i = 0; i <= 30; i++) w2.sample(i === 15 ? 40 : 90, NOW + i * 10000); // one dip resets the alarm
  assert.equal(w2.alarm(NOW + 300000), false);
  const w3 = new G.CpuWindow();
  for (let i = 0; i <= 6; i++) w3.sample(99, NOW + i * 10000); // only 1 min of history
  assert.equal(w3.alarm(NOW + 60000), false);
  assert.equal(w3.current(), 99);
  assert.equal(G.cpuPercentFromCpus([{ times: { user: 0, nice: 0, sys: 0, idle: 100, irq: 0 } }], [{ times: { user: 50, nice: 0, sys: 0, idle: 150, irq: 0 } }]), 50);
});

test('CrashLoop: three unrequested non-zero exits in 10 min pause automatic starts with growing backoff', () => {
  const c = new G.CrashLoop();
  assert.equal(c.exit('A', { exitCode: 1 }, NOW).inLoop, false);
  assert.equal(c.exit('A', { exitCode: 1 }, NOW + MIN).inLoop, false);
  const third = c.exit('A', { exitCode: 1 }, NOW + 2 * MIN);
  assert.equal(third.inLoop, true); assert.equal(third.backoffMin, 10);
  assert.equal(c.blocked('A', NOW + 5 * MIN), true);
  assert.equal(c.blocked('A', NOW + 13 * MIN), false); // backoff over
  assert.equal(c.exit('A', { exitCode: 1 }, NOW + 3 * MIN).backoffMin, 20); // fourth exit doubles the backoff
  assert.equal(c.exit('A', { exitCode: 1, requested: true }, NOW + 4 * MIN).count, 0); // Stop/Restart clears it
  const b = new G.CrashLoop();
  b.exit('B', { exitCode: 1 }, NOW); b.exit('B', { exitCode: 1 }, NOW + MIN);
  assert.equal(b.exit('B', { exitCode: 1 }, NOW + 11 * MIN).inLoop, false); // first exit fell out of the window
  assert.equal(b.exit('B', { exitCode: 0 }, NOW + 12 * MIN).count, 0); // a clean exit clears it
  assert.equal(b.blocked('Nobody'), false);
});

test('buildAlerts covers emergency, KILL, CPU, disk, crash loops and red components', () => {
  const alerts = G.buildAlerts({ emergency: { active: true, since: 's', reasons: ['limit'] }, killExists: true, cpu: 91, cpuAlarm: true, diskFreeBytes: 2 * 1024 ** 3, crashLoops: [{ name: 'Rosa', count: 3, backoffMin: 10 }], components: [{ id: 'shop-conveyor', label: 'Shop conveyor', status: 'bad' }, { id: 'ok', status: 'ok' }] });
  assert.deepEqual(alerts.map((a) => a.key), ['emergency', 'kill', 'cpu', 'disk', 'crash:Rosa', 'components']);
  assert.match(alerts[5].text, /Shop conveyor is down or stale/);
  assert.deepEqual(G.buildAlerts({ emergency: { active: false }, diskFreeBytes: 50 * 1024 ** 3, components: [] }), []);
});

test('schedFilter builds one PowerShell filter for every sched-tasks component', () => {
  assert.equal(schedFilter([{ names: ["Team O'Neil"], prefixes: ['Nightly-'] }]), "$_.TaskName -eq 'Team O''Neil' -or $_.TaskName -like 'Nightly-*'");
  assert.equal(schedFilter([]), null);
});

// ---- the main-process class with injected probes: no real files, processes or sockets ----
function fixture({ testMode = false, autoWake = {}, lastOutputMin = 25, task = { id: 'T-1', state: 'RUNNING' } } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-console-guardian-'));
  const configFile = path.join(dir, 'guardian.json');
  fs.writeFileSync(configFile, JSON.stringify({
    tickSec: 60, agents: { asleepMin: 20, wakeMessage: 'Check your task.md and continue your assigned job', autoWakeMinIntervalMin: 30 },
    alerts: { emergencyFile: 'E', killFile: 'K', diskPath: 'C:/', diskMinGb: 5 },
    components: [
      { id: 'arena-loop', label: 'Arena', team: 'Trading', type: 'file-age', path: 'loop.log', staleMin: 10, restart: 'pm2 restart arena-loop' },
      { id: 'shop-conveyor', label: 'Shop conveyor', team: 'Etsy', type: 'file-age', path: 'conveyor.log', staleMin: 120 },
      { id: 'pm2', type: 'pm2', apps: ['arena-loop'] },
      { id: 'sched', type: 'sched-tasks', names: ['Morning Sync'], everySec: 300 },
      { id: 'hub', type: 'http', url: 'http://hub/' },
      { id: 'crew', type: 'crew-board', readyWaitMin: 60, runningStaleMin: 60 },
    ],
  }));
  const sent = [];
  const running = new Set(['Rosa', 'Team']);
  const ptys = {
    snapshot: () => ({ Rosa: { status: 'idle', lastOutputAt: new Date(NOW - lastOutputMin * MIN).toISOString(), pid: 1 }, Team: { status: 'working', lastOutputAt: new Date(NOW).toISOString(), pid: 2 }, Sable: { status: 'stopped', exitCode: 1, crashLoop: { count: 3, inLoop: true, backoffMin: 10 } } }),
    isRunning: (n) => running.has(n), send: (n, t) => { sent.push([n, t]); return true; },
  };
  const probes = {
    statFile: (p) => (p === 'loop.log' ? { exists: true, mtimeMs: NOW - 2 * MIN } : p === 'conveyor.log' ? { exists: true, mtimeMs: Date.parse('2026-10-03T08:08:42Z') } : { exists: p === 'K' }),
    tailText: () => '', pm2List: async () => G.parsePm2(PM2), schedTasks: async () => G.parseSchedTasks(SCHED), httpProbe: async () => ({ status: 200, body: 'ok' }),
    diskFree: () => 40 * 1024 ** 3, readJson: () => ({ active: true, since: 'x', reasons: ['test'] }), cpus: () => [{ times: { user: 0, nice: 0, sys: 0, idle: 100, irq: 0 } }],
  };
  const crewDocs = { tasks: async () => ({ docs: [{ id: 'T-1', state: 'RUNNING', assigned_agent: 'etsy-lead', updated_at: new Date(NOW - 90 * MIN).toISOString() }], full: true }) };
  const hub = { last: { Rosa: { task }, Team: {}, Sable: { task: { id: 'T-2', state: 'READY' } } }, rawTasks: [] };
  const g = new Guardian({ configFile, outputFile: path.join(dir, 'out.json'), ptys, hub, crewDocs, agents: () => [{ name: 'Team', group: 'Lead' }, { name: 'Rosa', group: 'Etsy' }, { name: 'Sable', group: 'Etsy' }], settings: () => ({ autoWake }), testMode, probes });
  return { g, dir, sent, probes };
}

test('Guardian.tick evaluates every component, flags the sleeping agent and writes the output file', async () => {
  const f = fixture();
  const snap = await f.g.tick(NOW);
  const by = Object.fromEntries(snap.components.map((c) => [c.id, c]));
  assert.equal(by['arena-loop'].status, 'ok');
  assert.equal(by['shop-conveyor'].status, 'bad');
  assert.equal(by['shop-conveyor'].restart, '');
  assert.equal(by['arena-loop'].restart, 'pm2 restart arena-loop');
  assert.equal(by.pm2.status, 'ok');
  assert.equal(by.sched.status, 'ok');
  assert.equal(by.hub.status, 'ok');
  assert.equal(by.crew.status, 'bad');
  assert.equal(snap.overall, 'bad');
  const agents = Object.fromEntries(snap.agents.map((a) => [a.name, a]));
  assert.equal(agents.Rosa.state, 'asleep');
  assert.equal(agents.Team.state, 'working');
  assert.equal(agents.Team.lead, true);
  assert.equal(agents.Sable.state, 'crash-loop');
  assert.equal(agents.Sable.canWake, false);
  assert.deepEqual(snap.alerts.map((a) => a.key), ['emergency', 'kill', 'crash:Sable', 'components']);
  const written = JSON.parse(fs.readFileSync(path.join(f.dir, 'out.json'), 'utf8'));
  assert.equal(written.at, new Date(NOW).toISOString());
  assert.equal(written.components.length, 6);
  assert.deepEqual(f.sent, []); // auto-wake is opt-in: nothing was typed
  fs.rmSync(f.dir, { recursive: true, force: true });
});

test('Guardian: per-component intervals skip fresh probes, and failing probes never break the tick', async () => {
  const f = fixture();
  let schedCalls = 0; f.g.probes.schedTasks = async () => { schedCalls++; return G.parseSchedTasks(SCHED); };
  f.g.probes.httpProbe = async () => { throw new Error('boom'); };
  await f.g.tick(NOW); await f.g.tick(NOW + 60 * 1000); await f.g.tick(NOW + 120 * 1000);
  assert.equal(schedCalls, 1); // everySec 300: probed once in three ticks
  assert.equal(f.g.snapshot.components.find((c) => c.id === 'hub').status, 'unknown');
  assert.match(f.g.snapshot.components.find((c) => c.id === 'hub').detail, /probe failed: boom/);
  fs.rmSync(f.dir, { recursive: true, force: true });
});

test('Guardian auto-wake: opt-in, only asleep agents, at most once per 30 minutes; manual Wake works any time', async () => {
  const f = fixture({ autoWake: { Rosa: true, Team: true, Sable: true } });
  await f.g.tick(NOW);
  assert.deepEqual(f.sent, [['Rosa', 'Check your task.md and continue your assigned job']]); // Team is working, Sable not running
  await f.g.tick(NOW + 10 * MIN);
  await f.g.tick(NOW + 29 * MIN);
  assert.equal(f.sent.length, 1); // rate limited
  await f.g.tick(NOW + 31 * MIN);
  assert.equal(f.sent.length, 2);
  assert.equal(f.g.snapshot.wakes.filter((w) => w.reason === 'auto').length, 2);
  assert.deepEqual(f.g.wake('Team', { now: NOW + 32 * MIN }), { ok: true });
  assert.deepEqual(f.g.wake('Sable', { now: NOW + 32 * MIN }), { ok: false, error: 'Sable is not running' });
  assert.equal(f.sent.length, 3);
  fs.rmSync(f.dir, { recursive: true, force: true });
});

test('Guardian in test mode (hidden screenshot/selftest runs) never auto-wakes', async () => {
  const f = fixture({ autoWake: { Rosa: true }, testMode: true });
  await f.g.tick(NOW);
  assert.deepEqual(f.sent, []);
  assert.equal(f.g.snapshot.testMode, true);
  fs.rmSync(f.dir, { recursive: true, force: true });
});
