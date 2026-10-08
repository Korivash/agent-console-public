'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const B = require('../src/shared/brain');
const { FileTail, parseJsonl } = require('../src/shared/tail');
const { buildAllowlist, isAllowed } = require('../src/shared/paths');
const { DEFAULTS } = require('../src/shared/config');

test('loop.log lines are tagged by agent and stage', () => {
  const o = B.tagLoopLine('2026-10-02T21:58:43.298Z Orion MKBTCD-26OCT0317-T83499.99 verified: rule=fresh research');
  assert.strictEqual(o.agent, 'Orion'); assert.strictEqual(o.conv, 'verify'); assert.strictEqual(o.ticker, 'MKBTCD-26OCT0317-T83499.99'); assert.strictEqual(o.level, 'good');
  assert.strictEqual(B.tagLoopLine('2026-10-02T22:00:00.769Z Thomas turn start (3 proposed)').stage, 'thinking');
  assert.strictEqual(B.tagLoopLine('2026-10-02T21:20:20.867Z Zuke: zuke via claude').agent, 'Zuke');
  assert.strictEqual(B.tagLoopLine('2026-10-02T21:59:44.836Z fast lane: MKBTCD-26OCT0317-T83249.99 -> skipped (hourly limit)').agent, 'Zuke');
  assert.strictEqual(B.tagLoopLine('2026-10-02T22:01:42.675Z settle: MKETH15M-26OCT021800-00 settled YES: 4 NO -> $0.00').agent, 'Settle');
  assert.strictEqual(B.tagLoopLine('2026-10-02T21:58:48.046Z Cipher schema rejected: Error: Invalid').level, 'bad');
  assert.strictEqual(B.tagLoopLine('2026-10-02T21:58:48.046Z 15m desk armed').agent, '15m');
  assert.strictEqual(B.tagLoopLine('2026-10-02T21:58:48.046Z thomas rule (fifteen_min) abc: REFUSED').agent, 'Thomas');
  assert.strictEqual(B.tagLoopLine('2026-10-02T21:58:48.046Z something odd happened').agent, 'Loop');
  assert.strictEqual(B.tagLoopLine('continuation line without a stamp'), null);
  assert.strictEqual(B.tagLoopLine(''), null);
  assert.strictEqual(B.turnStartAgent('Thomas turn start (3 proposed)'), 'Thomas');
});

test('turn files: zuke actions, thomas decisions, codex notes, junk', () => {
  const z = B.parseTurn('zuke-2026-10-02T18-50-53-775Z.json', JSON.stringify({ actions: [{ type: 'propose', ticker: 'MKETH15M-26OCT021800-00', side: 'no', reason: 'x' }] }));
  assert.match(z.text, /Zuke decided: propose NO ETH MKETH15M/); assert.strictEqual(z.conv, 'propose'); assert.deepStrictEqual(z.tickers, ['MKETH15M-26OCT021800-00']);
  assert.strictEqual(z.t, Date.parse('2026-10-02T18:50:53.775Z'));
  const p = B.parseTurn('zuke-2026-10-02T21-50-11-738Z.json', '{"actions":[{"type":"pass"}]}');
  assert.strictEqual(p.text, 'Zuke decided: pass'); assert.strictEqual(p.level, 'dim');
  const t = B.parseTurn('thomas-2026-10-02T20-34-17-378Z.json', JSON.stringify({ decisions: [{ id: 'aaaaaaaa-1', action: 'reject', reason: 'r' }, { id: 'bbbbbbbb-2', action: 'approve', contracts: 2 }] }));
  assert.match(t.text, /Thomas decided: 1 reject, 1 approve/); assert.strictEqual(t.level, 'good');
  const c = B.parseTurn('codex-2026-09-30T15-18-45-159Z.json', JSON.stringify({ notes: 'No orders: nothing '.repeat(30) }));
  assert.match(c.text, /^Codex research turn: No orders/); assert.ok(c.text.length < 220);
  const bad = B.parseTurn('zuke-2026-10-02T21-50-11-738Z.json', '{"actions": [');
  assert.match(bad.text, /unparseable/); assert.strictEqual(bad.level, 'warn');
  assert.strictEqual(B.parseTurn('zuke-schema.json', '{}'), null);
  const long = B.parseTurn('codex-2026-09-30T15-18-45-159Z.json', JSON.stringify({ notes: 'n', prompt: 'P'.repeat(5000) }));
  assert.ok(long.detail.length < 1000, 'prompts are truncated');
});

test('proposal -> decision linking by id, fills and settles', () => {
  const L = new B.ProposalLinker();
  const prop = { id: 'p1', desk: '15m', ticker: 'MKETH15M-26OCT021800-00', side: 'no', contracts: 4, max_entry: 0.19, reason: '15m desk [fair]: edge', created_at: '2026-10-02T21:52:20.931Z' };
  const e1 = L.onProposal(prop);
  assert.strictEqual(e1.text.startsWith('15m proposed BUY NO ETH 4 @ $0.19 - '), true);
  assert.strictEqual(L.onProposal(prop), null, 'duplicate proposal rows are ignored');
  const e2 = L.onDecision({ proposal_id: 'p1', status: 'approved', approver: 'thomas', approved_contracts: 4, decided_at: '2026-10-02T21:52:20.965Z', decision_reason: 'rule:thomas:15m: looks fine' });
  assert.strictEqual(e2.pid, 'p1'); assert.strictEqual(e2.level, 'good');
  assert.match(e2.text, /^Thomas approved 4 contracts \(15m: BUY NO ETH 4 @ \$0\.19\) - looks fine/);
  assert.deepStrictEqual(e2.tickers, ['MKETH15M-26OCT021800-00']);
  const rej = L.onDecision({ proposal_id: 'zz', status: 'rejected', approver: 'thomas', decided_at: '2026-10-02T21:52:20.965Z', decision_reason: 'stale' });
  assert.strictEqual(rej.level, 'bad'); assert.match(rej.text, /rejected proposal zz - stale/);
  assert.strictEqual(L.onDecision({ proposal_id: 'zz', status: 'rejected' }), null);
  const buy = L.onTeam({ type: 'fill', at: '2026-10-02T21:52:23.284Z', ticker: prop.ticker, side: 'no', action: 'buy', contracts: 4, price: 0.19, fee: 0.04, by: 'codex' });
  assert.match(buy.text, /^BOUGHT 4 NO ETH @ \$0\.19/); assert.strictEqual(buy.level, 'good');
  const st = L.onTeam({ type: 'settle', at: '2026-10-02T22:01:42.019Z', ticker: prop.ticker, side: 'no', contracts: 4, payout: 0, result: 'yes' });
  assert.match(st.text, /SETTLED ETH NO x4: yes -\$0\.80/); assert.strictEqual(st.level, 'bad');
  assert.strictEqual(L.onTeam({ type: 'deposit' }), null);
  assert.strictEqual(L.onDecision(null), null);
});

test('desk rows: qualified/result shown, no-edge candidates collapse per window', () => {
  const C = new B.Collapser();
  const mkc = (sec, reason) => B.parseDeskRow({ kind: 'candidate', at: `2026-10-02T22:00:${sec}.000Z`, ticker: 'MKETH15M-26OCT021815-15', qualified: false, reason });
  const outs = [mkc('06', 'no edge'), mkc('16', 'no edge'), mkc('26', 'spot stale')].map((e) => C.apply(e, B.labelFor(e.collapse)));
  assert.strictEqual(outs[0].id, outs[2].id, 'one row per window');
  assert.strictEqual(outs[2].count, 3);
  assert.match(outs[2].text, /^MKETH15M-26OCT021815: 3 candidates, no entry - last: spot stale/);
  assert.match(outs[2].detail, /2x no edge/);
  const other = B.parseDeskRow({ kind: 'candidate', at: '2026-10-02T22:00:30.000Z', ticker: 'MKBTC15M-26OCT021815-15', qualified: false, reason: 'no edge' });
  assert.notStrictEqual(C.apply(other, B.labelFor(other.collapse)).id, outs[0].id);
  const q = B.parseDeskRow({ kind: 'candidate', at: '2026-10-02T21:52:15.743Z', ticker: 'MKETH15M-26OCT021800-00', side: 'no', qualified: true, ask: 0.19, edge: 0.0589, seconds_to_close: 464 });
  assert.strictEqual(q.collapse, undefined); assert.match(q.text, /^qualified NO ETH: ask 0\.19 edge 0\.059/);
  const r = B.parseDeskRow({ kind: 'result', at: '2026-10-02T22:00:36.353Z', ticker: 'MKETH15M-26OCT021800-00', side: 'no', contracts: 4, result: 'yes', net: -0.8031, proposal_id: 'p1' });
  assert.strictEqual(r.level, 'bad'); assert.match(r.text, /-\$0\.80/);
  const held = B.parseDeskRow({ kind: 'exit', at: '2026-10-02T21:59:51.333Z', ticker: 'MKETH15M-26OCT021800-00', decision: 'held', reason: 'no bid' });
  assert.ok(held.collapse); const exit = B.parseDeskRow({ kind: 'exit', at: 'x', ticker: 'MKETH15M-26OCT021800-00', decision: 'sold', filled: true, price: 0.5 });
  assert.strictEqual(exit.collapse, undefined);
  assert.strictEqual(B.parseDeskRow({}), null); assert.strictEqual(B.parseDeskRow(null), null);
});

test('orion bursts collapse into one counter row', () => {
  const C = new B.Collapser();
  let last;
  for (let i = 0; i < 5; i++) {
    const tag = B.tagLoopLine(`2026-10-02T21:58:4${i}.000Z Orion MKBTCD-26OCT0317-T8${i}499.99 verified: ok`);
    last = C.apply({ t: tag.t, src: 'loop', agent: tag.agent, level: tag.level, text: tag.text, tickers: [tag.ticker], collapse: tag.collapse, conv: tag.conv }, B.labelFor(tag.collapse));
  }
  assert.strictEqual(last.count, 5); assert.strictEqual(last.text, 'Orion verified 5 markets (5 lines)'); assert.strictEqual(last.tickers.length, 5);
});

test('crew diffing emits state changes only', () => {
  const t = (id, state, agent = 'builder') => ({ id, state, assigned_agent: agent, priority: 1, project: 'p', title: `title ${id}` });
  const first = B.diffCrew(null, [t('T-1', 'RUNNING'), t('T-2', 'READY')]);
  assert.strictEqual(first.events.length, 0);
  const second = B.diffCrew(first.next, [t('T-1', 'VERIFYING'), t('T-2', 'RUNNING'), t('T-3', 'QUEUED'), t('T-4', 'BLOCKED')]);
  const txt = second.events.map((e) => e.text);
  assert.strictEqual(second.events.length, 3);
  assert.ok(txt.some((x) => /T-1 verifying \(was RUNNING\)/.test(x)));
  assert.ok(txt.some((x) => /T-2 started \(was READY\)/.test(x)));
  assert.ok(txt.some((x) => /T-4 failed/.test(x)));
  assert.strictEqual(second.events.find((e) => /T-4/.test(e.text)).level, 'bad');
  const third = B.diffCrew(second.next, [t('T-2', 'RUNNING'), t('T-3', 'QUEUED')]);
  assert.ok(third.events.some((e) => /T-1 left the list/.test(e.text)));
  assert.strictEqual(B.diffCrew(second.next, [t('T-1', 'VERIFYING'), t('T-2', 'RUNNING'), t('T-3', 'QUEUED'), t('T-4', 'BLOCKED')]).events.length, 0);
  const h1 = B.diffHubAgents(null, [{ id: 'a', name: 'Pixel', state: 'running', activity: 'x' }]);
  const h2 = B.diffHubAgents(h1.next, [{ id: 'a', name: 'Pixel', state: 'done', activity: 'shipped' }]);
  assert.strictEqual(h2.events.length, 1); assert.match(h2.events[0].text, /^done: shipped/); assert.strictEqual(h2.events[0].level, 'good');
});

test('digest, providers, stamped lines, onyx tolerate junk', () => {
  const d = B.parseDigest({ at: '2026-10-02T21:59:44.096Z', source: 'Researcher', channel: 'research-notes', text: 'Research packet MKBTCD-26OCT0317-T85999.99: research\\crypto\\x.md' });
  assert.strictEqual(d.conv, 'research'); assert.deepStrictEqual(d.tickers, ['MKBTCD-26OCT0317-T85999.99']);
  assert.strictEqual(B.parseDigest({}), null);
  assert.match(B.parseProvider({ at: '2026-10-02T21:55:22.271Z', name: 'thomas', provider: 'claude', ok: true, ms: 17745 }).text, /answered by claude in 17\.7s/);
  assert.strictEqual(B.parseProvider({ name: 'z', provider: 'c', ok: false, ms: 10 }).level, 'bad');
  assert.strictEqual(B.parseStampedLine('2026-10-02T20:37:00.896Z oversight: issues: 2 READY', 'lead', 'Claude').level, 'warn');
  assert.strictEqual(B.parseStampedLine('no stamp', 'lead', 'Claude'), null);
  assert.deepStrictEqual(B.parseOnyx({ assets: [{ asset: 'BTC', line: 'Last 1m: buyers', fresh: true, combined: { lean: 'UP' } }, null] }), [{ asset: 'BTC', line: 'Last 1m: buyers', lean: 'UP', fresh: true, ageSec: undefined }]);
  assert.deepStrictEqual(B.parseOnyx(null), []);
});

test('conversation groups chain steps by ticker; filters match', () => {
  const tk = 'MKETH15M-26OCT021800-00';
  const evs = [
    { id: 1, t: 5, conv: 'settle', tickers: [tk], level: 'bad', agent: 'Settle', src: 'team', text: 's' },
    { id: 2, t: 1, conv: 'research', tickers: [tk], level: 'info', agent: 'Researcher', src: 'digest', text: 'r' },
    { id: 3, t: 3, conv: 'propose', tickers: [tk], level: 'info', agent: '15m', src: 'proposals', text: 'p' },
    { id: 4, t: 4, conv: 'decide', tickers: [tk], level: 'good', agent: 'Thomas', src: 'proposals', text: 'd' },
    { id: 5, t: 9, tickers: [tk], level: 'info', agent: 'Loop', src: 'loop', text: 'not a chain step' },
    { id: 6, t: 2, conv: 'verify', tickers: ['MKBTCD-X-1'], level: 'good', agent: 'Orion', src: 'loop', text: 'v' },
  ];
  const g = B.buildConversation(evs);
  assert.strictEqual(g.length, 1, 'a verify-only ticker is not a conversation');
  const eth = g.find((x) => x.ticker === tk);
  assert.deepStrictEqual(eth.steps.map((s) => s.conv), ['research', 'propose', 'decide', 'settle']);
  assert.strictEqual(eth.outcome, 'bad');
  assert.ok(B.matches(evs[3], { agents: new Set(['thomas']), srcs: new Set(), q: '' }));
  assert.ok(!B.matches(evs[3], { agents: new Set(['zuke']), srcs: new Set(), q: '' }));
  assert.ok(B.matches(evs[3], { agents: new Set(), srcs: new Set(['proposals']), q: '' }));
});

test('FileTail follows by offset, handles partial lines, truncation and malformed rows', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-tail-'));
  const f = path.join(dir, 'a.jsonl');
  const tail = new FileTail(f, (p) => (fs.existsSync(p) ? p : null));
  assert.deepStrictEqual(tail.poll().lines, [], 'missing file is fine');
  fs.writeFileSync(f, '{"a":1}\n{"a":2}\n');
  assert.deepStrictEqual(tail.poll().lines, ['{"a":1}', '{"a":2}']);
  assert.deepStrictEqual(tail.poll().lines, [], 'nothing new, nothing re-read');
  fs.appendFileSync(f, '{"a":3}\n{"a":');
  assert.deepStrictEqual(tail.poll().lines, ['{"a":3}'], 'partial last line is held back');
  fs.appendFileSync(f, '4}\nnot json\n');
  const r = tail.poll();
  assert.deepStrictEqual(r.lines, ['{"a":4}', 'not json']);
  const parsed = parseJsonl(r.lines);
  assert.strictEqual(parsed.rows.length, 1); assert.strictEqual(parsed.skipped, 1);
  fs.writeFileSync(f, '{"b":1}\n'); // truncation / rotation
  assert.deepStrictEqual(tail.poll().lines, ['{"b":1}']);
  // large backlog: only the last 64 KB window is read, starting at a line boundary
  fs.writeFileSync(f, Array.from({ length: 20000 }, (_, i) => `line-${i}`).join('\n') + '\n');
  const big = tail.poll().lines;
  assert.ok(big.length < 20000 && big.length > 1000); assert.strictEqual(big[big.length - 1], 'line-19999'); assert.match(big[0], /^line-\d+$/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('allowlist covers only configured Brain sources', () => {
  const paths = { ...DEFAULTS.paths, loopLog: 'C:\\data\\loop.log', proposals: 'C:\\data\\proposals.jsonl', turnsDir: 'C:\\data\\turns', hubDigest: 'C:\\integration\\digest.jsonl', hubAgents: 'C:\\integration\\agents.json', shopResearch: 'C:\\data\\research', hubStatus: 'C:\\integration\\status.json' };
  const allow = buildAllowlist(paths);
  const ok = (p) => isAllowed(p, allow);
  for (const p of ['C:\\data\\loop.log', 'C:\\data\\proposals.jsonl', 'C:\\data\\turns\\providers.jsonl', 'C:\\integration\\digest.jsonl', 'C:\\integration\\agents.json', 'C:\\data\\research\\notes.md']) assert.ok(ok(p), p);
  for (const p of ['C:\\data\\other.json', 'C:\\private\\credentials.txt', 'C:\\integration\\other.json', 'C:\\data\\..\\..\\outside.txt']) assert.ok(!ok(p), p);
});
