'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildRoutingRows, parseOwnerInstructions } = require('../src/shared/routing');
const { parseCrewList } = require('../src/shared/tasks');

const NOW = Date.parse('2026-10-04T18:00:00Z');
const DOCS = [
  { id: 'T-1', title: 'Report sync silently stopped\nsecond line', state: 'RUNNING', assigned_agent: 'builder', requested_by: 'owner', routing_reason: 'Owner selected claude', created_at: '2026-10-04T15:00:00Z', updated_at: '2026-10-04T17:30:00Z' },
  { id: 'T-2', title: 'Lead-made task', state: 'READY', assigned_agent: 'sales-lead', requested_by: 'lead', created_at: '2026-10-04T16:00:00Z', updated_at: '2026-10-04T16:00:00Z' },
  { id: 'T-3', title: 'Old owner task', state: 'COMPLETED', assigned_agent: 'builder', requested_by: 'owner', created_at: '2026-09-01T00:00:00Z', updated_at: '2026-09-01T00:00:00Z' },
  { id: 'T-4', title: 'Recent owner task done', state: 'COMPLETED', assigned_agent: 'app-builder', requested_by: 'owner', created_at: '2026-10-04T10:00:00Z', updated_at: '2026-10-04T12:00:00Z' },
  { id: 'T-5', title: 'Unassigned owner ask', state: 'QUEUED', assigned_agent: null, requested_by: 'OWNER', created_at: '2026-10-04T17:50:00Z', updated_at: '2026-10-04T17:50:00Z' },
];
const ID_TO_NAME = { builder: 'Astra', 'sales-lead': 'Wren', 'app-builder': 'Luna' };
const INSTRUCTIONS = JSON.stringify([
  { ticker: 'NIGHTLY-BUILD', side: 'yes', rule: 'pause_when_red', threshold: 0.95, note: 'owner: hold it if tests fail', set_at: '2026-10-04T17:00:00Z' },
  'junk', null,
]);

test('parseOwnerInstructions tolerates junk', () => {
  assert.equal(parseOwnerInstructions(INSTRUCTIONS).length, 1);
  assert.deepEqual(parseOwnerInstructions('not json'), []);
  assert.deepEqual(parseOwnerInstructions('{"a":1}'), []);
});

test('full crew docs: only owner requests, closed ones for 48h, newest first, agent ids mapped to names', () => {
  const r = buildRoutingRows({ tasks: DOCS, instructions: parseOwnerInstructions(INSTRUCTIONS), forwards: [{ at: '2026-10-04T17:59:00Z', to: 'Wren', text: 'ship the release notes\nnow', ok: true }], idToName: ID_TO_NAME, instructionsTarget: 'job-runner', now: NOW });
  assert.equal(r.full, true);
  assert.deepEqual(r.rows.map((x) => x.id), ['console', 'T-5', 'T-1', 'NIGHTLY-BUILD', 'T-4']);
  const t1 = r.rows.find((x) => x.id === 'T-1');
  assert.equal(t1.title, 'Report sync silently stopped'); // first line only
  assert.equal(t1.to, 'Astra');
  assert.equal(t1.ageMin, 30);
  assert.equal(t1.createdMin, 180);
  assert.equal(t1.open, true);
  assert.equal(r.rows.find((x) => x.id === 'T-5').to, '(unassigned)');
  assert.equal(r.rows.find((x) => x.id === 'console').title, 'ship the release notes');
  assert.equal(r.rows.find((x) => x.id === 'NIGHTLY-BUILD').to, 'job-runner');
  assert.equal(r.rows.find((x) => x.id === 'NIGHTLY-BUILD').ageMin, 60);
  assert.deepEqual(r.counts, { open: 2, instructions: 1, forwards: 1 });
  assert.ok(!r.rows.some((x) => x.id === 'T-2'), 'lead-made tasks are not owner requests');
  assert.ok(!r.rows.some((x) => x.id === 'T-3'), 'closed tasks older than 48h drop out');
});

test('list fallback (no requested_by): every open task is listed with unknown source and no ages', () => {
  const rows = parseCrewList('T-9  READY     P1 builder        hub      Something\nT-8  COMPLETED P2 builder        hub      Done thing\n');
  const r = buildRoutingRows({ tasks: rows, idToName: ID_TO_NAME, now: NOW });
  assert.equal(r.full, false);
  assert.deepEqual(r.rows.map((x) => [x.id, x.source, x.ageMin, x.to]), [['T-9', 'unknown', null, 'Astra'], ['T-8', 'unknown', null, 'Astra']]);
});

test('limit caps the rows', () => {
  const r = buildRoutingRows({ tasks: DOCS, idToName: ID_TO_NAME, now: NOW, limit: 2 });
  assert.equal(r.rows.length, 2);
});
