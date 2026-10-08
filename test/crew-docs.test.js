'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { CrewDocs } = require('../src/main/crew-docs');

function files() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-console-crew-'));
  const store = path.join(dir, 'store.mjs'); fs.writeFileSync(store, '// fake');
  const tool = path.join(dir, 'crew.mjs'); fs.writeFileSync(tool, '// fake');
  return { dir, store, tool };
}

test('CrewDocs imports the store module once per TTL and shares one spawn between callers', async () => {
  const f = files(); const calls = [];
  const exec = (file, args, _o, cb) => { calls.push(args); cb(null, JSON.stringify([{ id: 'T-1', state: 'READY', requested_by: 'owner', updated_at: '2026-10-04T00:00:00Z' }]), ''); };
  const docs = new CrewDocs({ storeModule: f.store, crewTool: f.tool, ttlMs: 30000, exec });
  assert.equal(docs.available, true);
  const [a, b] = await Promise.all([docs.tasks(1000), docs.tasks(1000)]);
  assert.equal(a.full, true); assert.equal(a.docs[0].id, 'T-1'); assert.equal(b, a);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], '--input-type=module');
  assert.match(calls[0][2], /file:\/\/\//); // the store is imported by file URL
  await docs.tasks(20000); assert.equal(calls.length, 1); // cached
  await docs.tasks(40000); assert.equal(calls.length, 2); // TTL over
  fs.rmSync(f.dir, { recursive: true, force: true });
});

test('CrewDocs falls back to `crew.mjs list` text when the store fails, and reports the error', async () => {
  const f = files();
  const exec = (file, args, _o, cb) => (args[0] === '--input-type=module' ? cb(new Error('ECONNREFUSED mariadb'), '', '') : cb(null, 'T-2  RUNNING   P1 builder        hub      Fix it\n', ''));
  const docs = new CrewDocs({ storeModule: f.store, crewTool: f.tool, exec });
  const r = await docs.tasks();
  assert.equal(r.full, false);
  assert.equal(r.docs[0].id, 'T-2');
  assert.match(r.error, /crew store: ECONNREFUSED/);
  const none = new CrewDocs({ storeModule: '', crewTool: '', exec });
  assert.equal(none.available, false);
  assert.deepEqual(await none.tasks(), { docs: null, full: false, error: 'no crew tool configured', at: (await none.tasks()).at });
  fs.rmSync(f.dir, { recursive: true, force: true });
});
