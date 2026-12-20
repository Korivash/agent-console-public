'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createControlServer, isLoopback } = require('../src/main/control-server');

async function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-console-control-'));
  const filePath = path.join(dir, 'control.json');
  const agents = [
    { name: 'Wren', group: 'Ops', model: 'sonnet' },
    { name: 'Korivash', group: 'Lead', model: 'opus' },
    { name: 'Idle', group: 'Ops', model: 'haiku' },
  ];
  const running = new Set(['Wren', 'Korivash']);
  const calls = []; const scheduled = [];
  const ptys = {
    get: (name) => running.has(name) ? { startedAt: '2026-10-03T00:00:00.000Z' } : null,
    isRunning: (name) => running.has(name),
    restart: async (agent) => { calls.push(agent.name); return { ok: true }; },
    send: (name, line) => { sent.push([name, line]); return true; },
  };
  const sent = []; const forwarded = [];
  const server = createControlServer({ agents, ptys, filePath, effectiveAgent: (a) => ({ ...a, model: `effective-${a.model}` }), schedule: (fn, delay) => scheduled.push({ fn, delay }), forward: (...args) => forwarded.push(args) });
  const info = await server.start();
  async function request(method, route, { token = server.token, body } = {}) {
    const response = await fetch(`http://127.0.0.1:${info.port}${route}`, {
      method, headers: { ...(token == null ? {} : { 'x-console-token': token }), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, json: await response.json() };
  }
  return { server, filePath, dir, info, request, calls, scheduled, sent, forwarded };
}

test('control server requires the timing-safe token and reports agents', async (t) => {
  const f = await fixture(); t.after(async () => { await f.server.stop(); fs.rmSync(f.dir, { recursive: true, force: true }); });
  assert.equal((await f.request('GET', '/agents', { token: 'wrong' })).status, 401);
  const result = await f.request('GET', '/agents');
  assert.equal(result.status, 200);
  assert.deepEqual(result.json[0], { name: 'Wren', group: 'Ops', running: true, status: 'working', model: 'effective-sonnet', startedAt: '2026-10-03T00:00:00.000Z', exitCode: null });
  assert.deepEqual(JSON.parse(fs.readFileSync(f.filePath)), f.info);
});

test('control server accepts only loopback remote addresses', () => {
  assert.equal(isLoopback('127.0.0.1'), true);
  assert.equal(isLoopback('::1'), true);
  assert.equal(isLoopback('::ffff:127.0.0.1'), true);
  assert.equal(isLoopback('192.168.1.2'), false);
});

test('restart rejects unknown agents and protects the lead', async (t) => {
  const f = await fixture(); t.after(async () => { await f.server.stop(); fs.rmSync(f.dir, { recursive: true, force: true }); });
  assert.equal((await f.request('POST', '/agents/Nope/restart', { body: {} })).status, 404);
  assert.equal((await f.request('POST', '/agents/Korivash/restart', { body: {} })).status, 403);
  assert.deepEqual(f.calls, []);
  assert.deepEqual((await f.request('POST', '/agents/Korivash/restart', { body: { includeLead: true } })).json, { ok: true });
  assert.deepEqual(f.calls, ['Korivash']);
});

test('restart-all schedules only running non-lead agents at 3 second intervals', async (t) => {
  const f = await fixture(); t.after(async () => { await f.server.stop(); fs.rmSync(f.dir, { recursive: true, force: true }); });
  const result = await f.request('POST', '/agents/restart-all', { body: {} });
  assert.deepEqual(result.json, ['Wren']);
  assert.deepEqual(f.scheduled.map((item) => item.delay), [0]);
  f.scheduled[0].fn();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(f.calls, ['Wren']);
});

test('save-all uses the authenticated control endpoint and includes running lead terminals', async (t) => {
  const f = await fixture(); t.after(async () => { await f.server.stop(); fs.rmSync(f.dir, { recursive: true, force: true }); });
  assert.equal((await f.request('POST', '/agents/save-all', { token: 'wrong', body: {} })).status, 401);
  assert.deepEqual((await f.request('POST', '/agents/save-all', { body: {} })).json, ['Wren', 'Korivash']);
  assert.deepEqual(f.sent, [['Wren', require('../src/shared/save-all').SAVE_LINE], ['Korivash', require('../src/shared/save-all').SAVE_LINE]]);
});

test('rejects a foreign Host header (DNS rebinding)', async (t) => {
  const f = await fixture(); t.after(async () => { await f.server.stop(); fs.rmSync(f.dir, { recursive: true, force: true }); });
  const status = await new Promise((resolve, reject) => {
    const req = require('http').request({ host: '127.0.0.1', port: f.info.port, path: '/agents', headers: { host: 'evil.example:80', 'x-console-token': f.server.token } }, (res) => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject); req.end();
  });
  assert.equal(status, 403);
});

test('agents may be a getter so config reloads reach the endpoint; status and exit code are reported', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-console-control-'));
  let list = [{ name: 'Wren', group: 'Ops', model: 'sonnet' }];
  const ptys = { get: (n) => (n === 'Wren' ? { status: 'waiting', startedAt: 'x', exitCode: null } : { status: 'stopped', startedAt: 'y', exitCode: 1 }), isRunning: (n) => n === 'Wren', restart: async () => ({ ok: true }) };
  const server = createControlServer({ agents: () => list, ptys, filePath: path.join(dir, 'control.json') });
  const info = await server.start();
  t.after(async () => { await server.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const get = async () => (await fetch(`http://127.0.0.1:${info.port}/agents`, { headers: { 'x-console-token': server.token } })).json();
  assert.deepEqual((await get()).map((a) => [a.name, a.status, a.exitCode]), [['Wren', 'waiting', null]]);
  list = list.concat([{ name: 'Nova', group: 'Ops', model: 'haiku' }]);
  assert.deepEqual((await get()).map((a) => [a.name, a.status, a.exitCode]), [['Wren', 'waiting', null], ['Nova', 'stopped', 1]]);
});

test('send types one sanitised line into a running agent and reports it to the forward hook', async (t) => {
  const f = await fixture(); t.after(async () => { await f.server.stop(); fs.rmSync(f.dir, { recursive: true, force: true }); });
  assert.equal((await f.request('POST', '/agents/Korivash/send', { token: 'wrong', body: { text: 'hi' } })).status, 401);
  assert.equal((await f.request('POST', '/agents/Nobody/send', { body: { text: 'hi' } })).status, 404);
  assert.equal((await f.request('POST', '/agents/Idle/send', { body: { text: 'hi' } })).status, 409, 'not running');
  assert.equal((await f.request('POST', '/agents/Korivash/send', { body: { text: '\r\n\x03' } })).status, 400, 'nothing left after sanitising');
  const r = await f.request('POST', '/agents/Korivash/send', { body: { text: '[Discord relay] status\x1b[2J please\r\nrm -rf /', from: 'discord relay' } });
  assert.equal(r.status, 200);
  assert.deepEqual(f.sent, [['Korivash', '[Discord relay] status [2J please rm -rf /']], 'one line, control chars collapsed, Enter only from ptys.send');
  assert.deepEqual(f.forwarded, [['Korivash', '[Discord relay] status [2J please rm -rf /', 'discord relay', true]]);
  const big = await f.request('POST', '/agents/Korivash/send', { body: { text: 'x'.repeat(5000) } });
  assert.equal(big.status, 413, 'body cap still applies');
});
