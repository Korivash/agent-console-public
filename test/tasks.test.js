'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseCrewList, crewIdToName, crewIdsForAgent, pickTask, hubActivityFor, mapTasks } = require('../src/shared/tasks');

const LIST = `
T-20261002-128  VERIFYING P0 builder        hub      24/7 without a lead session: hourly headless oversight
T-20261002-120  READY     P0 builder-2      social   Media: daily posting is blocked since 9/30
T-20261002-129  READY     P1 builder        hub      Etsy write access: edit titles/tags (API)
T-20261002-127  RUNNING   P1 builder        hub      Etsy: show 1-5 in stock instead of 999
T-20261002-130  QUEUED    P1 etsy-lead      shop     Rosa: marketing wave 1
T-20261002-126  READY     P1 etsy-research  shop     Sable: how to get the shop seen
T-20261002-999  READY     P2 -              hub      unassigned task
garbage line that does not match
`;

const CREW = { agents: [
  { id: 'builder', name: 'Astra' }, { id: 'builder-2', name: 'Nova' }, { id: 'etsy-lead', name: 'Rosa' },
  { id: 'etsy-research', name: 'Sable' }, { id: 'code-reviewer', name: 'Reviewer' }, { id: 'lead-trader', name: 'Zuke' },
] };

test('parseCrewList parses id/state/priority/agent/project/title and skips junk', () => {
  const tasks = parseCrewList(LIST);
  assert.equal(tasks.length, 7);
  assert.deepEqual(tasks[0], { id: 'T-20261002-128', state: 'VERIFYING', priority: 0, assigned_agent: 'builder', project: 'hub', title: '24/7 without a lead session: hourly headless oversight' });
  assert.equal(tasks[6].assigned_agent, null);
});

test('crewIdsForAgent matches by name, by id-equals-name, and by explicit crewId', () => {
  const map = crewIdToName(CREW);
  assert.deepEqual(crewIdsForAgent({ name: 'Rosa' }, map), ['etsy-lead']);
  assert.deepEqual(crewIdsForAgent({ name: 'Builder' }, map), ['builder']);       // folder "Builder" -> crew id "builder"
  assert.deepEqual(crewIdsForAgent({ name: 'Reviewer' }, map), ['code-reviewer']);
  assert.deepEqual(crewIdsForAgent({ name: 'Zuke', crewId: 'lead-trader' }, map), ['lead-trader']);
  assert.deepEqual(crewIdsForAgent({ name: 'Nimbus' }, map), ['nimbus']);         // unknown: fall back to lowercased name
});

test('pickTask prefers RUNNING over READY, then lower priority number', () => {
  const tasks = parseCrewList(LIST);
  const t = pickTask(tasks, ['builder']);
  assert.equal(t.id, 'T-20261002-127');                         // RUNNING beats READY and VERIFYING is not shown
  assert.equal(pickTask(tasks, ['builder-2']).id, 'T-20261002-120');
  assert.equal(pickTask(tasks, ['etsy-lead']), null);           // QUEUED is not shown
  assert.equal(pickTask(tasks, ['nope']), null);
});

test('hubActivityFor returns the latest fresh non-done entry for that name', () => {
  const now = Date.parse('2026-10-02T06:00:00Z');
  const hub = [
    { name: 'Iris', state: 'done', activity: 'old', at: '2026-10-02T05:00:00Z' },
    { name: 'Iris', state: 'running', activity: 'researching', at: '2026-10-02T01:00:00Z' },
    { name: 'iris', state: 'running', activity: 'newest', at: '2026-10-02T03:00:00Z' },
    { name: 'Bob', state: 'working', activity: 'stale from days ago', at: '2026-09-29T00:00:00Z' },
  ];
  assert.equal(hubActivityFor('Iris', hub, now).activity, 'newest');
  assert.equal(hubActivityFor('Bob', hub, now), null);          // older than 12h is ignored
  assert.equal(hubActivityFor('Bob', null, now), null);
});

test('mapTasks builds one entry per console agent', () => {
  const agents = [{ name: 'Builder' }, { name: 'Rosa' }, { name: 'Sable' }];
  const out = mapTasks(agents, LIST, CREW, []);
  assert.equal(out.Builder.task.title, 'Etsy: show 1-5 in stock instead of 999');
  assert.equal(out.Rosa.task, null);
  assert.equal(out.Sable.task.state, 'READY');
  assert.equal(out.Rosa.activity, null);
});
