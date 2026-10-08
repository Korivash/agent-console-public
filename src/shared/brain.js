'use strict';
// Pipeline Brain: pure parsers that turn the pipeline's own log/data files into one stream of
// events. No fs, no network, no LLM. Every parser tolerates malformed input (returns null / skips).
//
// Event: { id, key?, t, src, agent, level, text, detail?, tickers?, conv?, pid?, count? }
//   level: info | good | bad | warn | dim      conv: research | verify | propose | decide | fill | settle

const MAX_DETAIL = 8000;
const TICKER_RE = /\bMK[A-Z0-9]+-[A-Z0-9.-]*[A-Z0-9]/;
const CRYPTO_RE = /^MK(BTC|ETH|SOL|DOGE|XRP|BNB|HYPE)/;

const clip = (s, n) => { s = String(s == null ? '' : s); return s.length > n ? `${s.slice(0, n - 1)}...` : s; };
const cap = (s) => { s = String(s || ''); return s ? s[0].toUpperCase() + s.slice(1) : s; };
const money = (n) => `${n < 0 ? '-' : '+'}$${Math.abs(n).toFixed(2)}`;
const tickerOf = (s) => { const m = TICKER_RE.exec(String(s || '')); return m ? m[0] : null; };
function assetOf(ticker) { const m = CRYPTO_RE.exec(String(ticker || '')); return m ? m[1] : (ticker || '?'); }
/** MKETH15M-26OCT021815-15 -> MKETH15M-26OCT021815 (one 15-minute window). */
function windowOf(ticker) { return String(ticker || '').replace(/-\d\d$/, ''); }
const pretty = (o) => clip(JSON.stringify(trimDeep(o), null, 2), MAX_DETAIL);

// ---------------- loop.log ----------------
const TS_RE = /^(\d{4}-\d\d-\d\dT[\d:.]+Z)\s+(.*)$/;
const LEAD = {
  zuke: 'Zuke', thomas: 'Thomas', orion: 'Orion', sol: 'Sol', nimbus: 'Nimbus', iris: 'Iris', cipher: 'Cipher',
  scout: 'Scout', juno: 'Juno', onyx: 'Onyx', codex: 'Codex', '15m': '15m', instant: 'Instant', risk: 'Risk',
  settle: 'Settle', reconcile: 'Settle', loop: 'Loop', spread: 'Spread', ticker: 'Ticker', arb: 'Arb', fast: 'Zuke',
  endgame: 'Endgame', academy: 'Academy', gemini: 'Gemini', near: 'Near-miss', owner: 'Owner', live: 'Live', crypto: 'Cipher',
};
const KEYWORDS = [
  ['Thomas', /\bthomas\b/i], ['Zuke', /\bzuke\b/i], ['Orion', /\borion\b/i], ['Sol', /\bsol\b/i], ['Nimbus', /\bnimbus\b/i],
  ['Cipher', /\bcipher\b/i], ['Iris', /\biris\b/i], ['Scout', /\bscout\b/i], ['Onyx', /\bonyx\b/i], ['15m', /\b15m\b|fifteen/i],
  ['Instant', /\binstant\b/i], ['Settle', /\bsettle/i], ['Risk', /\brisk\b/i],
];

function loopAgent(text) {
  const first = (/^([A-Za-z0-9]+)/.exec(text) || [])[1];
  if (first && LEAD[first.toLowerCase()]) return LEAD[first.toLowerCase()];
  for (const [name, re] of KEYWORDS) if (re.test(text)) return name;
  return 'Loop';
}

/** One loop.log line -> tagged object, or null when it has no timestamp (continuation line). */
function tagLoopLine(line) {
  const m = TS_RE.exec(String(line || '').trim());
  if (!m) return null;
  const text = m[2];
  const agent = loopAgent(text);
  let level = 'info';
  if (/\b(fail(ed|ure)?|error|refused|unavailable|exception|timed? ?out)\b/i.test(text)) level = 'bad';
  else if (/\b(rejected|skipped|stale|flagged|ambiguous|deferred)\b/i.test(text)) level = 'warn';
  else if (/\b(verified|approved|settled|complete|done|bought|filled)\b/i.test(text)) level = 'good';
  let stage = null; let conv = null; let collapse = null;
  if (agent === 'Orion' && /\bverified\b/.test(text)) { stage = 'verify'; conv = 'verify'; collapse = 'orion:verified'; level = 'good'; }
  else if (agent === 'Orion' && /\brejected\b/.test(text)) { stage = 'verify'; conv = 'verify'; collapse = 'orion:rejected'; }
  else if (/^fast lane:/.test(text)) { stage = 'fast lane'; collapse = `fast:${/skipped/.test(text) ? 'skipped' : /no proposal/.test(text) ? 'none' : 'other'}`; if (collapse === 'fast:skipped') level = 'dim'; }
  else if (/^Sol crypto:/.test(text)) { stage = 'research'; collapse = 'sol:crypto'; level = 'dim'; }
  else if (/^settle:/.test(text)) { stage = 'settle'; conv = 'settle'; level = /\$0\.00/.test(text) ? 'bad' : 'good'; }
  else if (/turn start/.test(text)) stage = 'thinking';
  else if (/turn done/.test(text)) stage = 'done';
  return { t: Date.parse(m[1]), agent, stage, level, text, ticker: tickerOf(text), conv, collapse };
}

/** "Thomas turn start (3 proposed)" -> "Thomas" (used for the "X thinking..." line). */
function turnStartAgent(text) { const m = /^(\w+) (?:codex )?turn start/i.exec(text); return m ? cap(m[1]) : null; }

// ---------------- turn files ----------------
function turnNameTime(file) {
  const m = /^([a-z0-9]+)-(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)-(\d+)Z\.json$/i.exec(String(file || ''));
  if (!m) return null;
  return { agent: cap(m[1]), t: Date.parse(`${m[2]}T${m[3]}:${m[4]}:${m[5]}.${m[6]}Z`) };
}

function trimDeep(v) {
  if (typeof v === 'string') return clip(v, 1500);
  if (Array.isArray(v)) return v.slice(0, 40).map((x) => trimDeep(x));
  if (v && typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v)) o[k] = /prompt/i.test(k) ? clip(v[k], 300) : trimDeep(v[k]);
    return o;
  }
  return v;
}

function describeAction(a) {
  if (!a || typeof a !== 'object') return 'action';
  const side = a.side ? String(a.side).toUpperCase() : '';
  const t = String(a.type || a.action || 'action').toLowerCase();
  if (t === 'pass') return 'pass';
  if (t === 'propose') return `propose ${side} ${a.ticker ? `${assetOf(a.ticker)} ` : ''}${a.ticker || ''}`.replace(/\s+/g, ' ').trim();
  if (t === 'exit' || t === 'sell') return `exit ${a.ticker || ''}`.trim();
  return `${t} ${a.ticker || ''}`.trim();
}

/** Extract the decision from one turn file. text = file content (<=64KB). */
function parseTurn(file, text, mtime) {
  const nt = turnNameTime(file);
  if (!nt) return null;
  const t = nt.t || mtime || Date.now();
  let j = null;
  try { j = JSON.parse(text); } catch { /* truncated or not JSON */ }
  const base = { t, agent: nt.agent, src: 'turns', conv: null, tickers: [] };
  if (!j || typeof j !== 'object') return { ...base, level: 'warn', text: `${nt.agent} turn (unparseable answer)`, detail: clip(text, MAX_DETAIL), decisions: [] };
  const detail = pretty(j);
  const decisions = [];
  let summary;
  let level = 'info';
  if (Array.isArray(j.actions)) {
    for (const a of j.actions) decisions.push(describeAction(a));
    const props = j.actions.filter((a) => a && /propose/i.test(a.type || ''));
    base.tickers = j.actions.map((a) => a && a.ticker).filter(Boolean);
    if (props.length) base.conv = 'propose';
    summary = `${nt.agent} decided: ${decisions.length ? decisions.join('; ') : 'nothing'}`;
    if (decisions.length && decisions.every((d) => d === 'pass')) level = 'dim';
    if (props.length) level = 'good';
  } else if (Array.isArray(j.decisions)) {
    const counts = {};
    for (const d of j.decisions) { const k = String((d && d.action) || '?'); counts[k] = (counts[k] || 0) + 1; decisions.push(`${k} ${String((d && d.id) || '').slice(0, 8)}`); }
    summary = `${nt.agent} decided: ${Object.keys(counts).map((k) => `${counts[k]} ${k}`).join(', ') || 'nothing'}`;
    level = j.decisions.some((d) => d && /approve/i.test(d.action || '')) ? 'good' : 'warn';
  } else if (typeof j.notes === 'string') {
    summary = `${nt.agent} research turn: ${clip(j.notes.replace(/\s+/g, ' '), 170)}`;
    if (Array.isArray(j.orders) && j.orders.length) { decisions.push(`${j.orders.length} orders`); level = 'good'; }
  } else {
    summary = `${nt.agent} turn: ${clip(JSON.stringify(j), 150)}`;
  }
  return { ...base, level, text: summary, detail, decisions };
}

// ---------------- proposals / decisions / team ----------------
function describeProposal(p) {
  const act = String(p.action || 'buy').toUpperCase();
  const px = p.max_entry != null ? ` @ $${Number(p.max_entry).toFixed(2)}` : '';
  return `${act} ${String(p.side || '').toUpperCase()} ${assetOf(p.ticker)} ${p.contracts != null ? p.contracts : ''}${px}`.replace(/\s+/g, ' ').trim();
}

/** Links proposals.jsonl and proposal-decisions.jsonl rows by proposal id; tracks fill cost for settle P/L. */
class ProposalLinker {
  constructor() { this.byId = new Map(); this.basis = new Map(); this.seenDecision = new Set(); }
  onProposal(p) {
    if (!p || typeof p !== 'object' || !p.id || this.byId.has(p.id)) return null;
    const agent = p.desk === '15m' ? '15m' : 'Zuke';
    const desc = describeProposal(p);
    this.byId.set(p.id, { agent, desc, ticker: p.ticker });
    if (this.byId.size > 600) this.byId.delete(this.byId.keys().next().value);
    const detail = [`id ${p.id}`, `tier ${p.tier || '-'}  expires ${p.expires_at || '-'}`, `reason: ${p.reason || ''}`,
      p.invalidating_conditions ? `invalidates if: ${[].concat(p.invalidating_conditions).join('; ')}` : '',
      p.research_packet_id ? `packet: ${p.research_packet_id}` : ''].filter(Boolean).join('\n');
    return { t: Date.parse(p.created_at) || Date.now(), src: 'proposals', agent, level: 'info', conv: 'propose', pid: p.id,
      tickers: p.ticker ? [p.ticker] : [], text: `${agent} proposed ${desc} - ${clip(p.reason, 160)}`, detail: clip(detail, MAX_DETAIL) };
  }
  onDecision(d) {
    if (!d || typeof d !== 'object' || !d.proposal_id) return null;
    const k = `${d.proposal_id}:${d.status}`;
    if (this.seenDecision.has(k)) return null;
    this.seenDecision.add(k);
    if (this.seenDecision.size > 2000) this.seenDecision.delete(this.seenDecision.values().next().value);
    const ref = this.byId.get(d.proposal_id);
    const who = cap(d.approver || 'thomas');
    const ok = /approv/i.test(d.status);
    const verb = ok ? `approved${d.approved_contracts != null ? ` ${d.approved_contracts} contracts` : ''}` : String(d.status || 'decided');
    const why = clip(String(d.decision_reason || '').replace(/^rule:[^:]*:[^:]*:\s*/, ''), 160);
    return { t: Date.parse(d.decided_at) || Date.now(), src: 'proposals', agent: who, level: ok ? 'good' : 'bad', conv: 'decide', pid: d.proposal_id,
      tickers: ref && ref.ticker ? [ref.ticker] : [],
      text: `${who} ${verb}${ref ? ` (${ref.agent}: ${ref.desc})` : ` proposal ${String(d.proposal_id).slice(0, 8)}`}${why ? ` - ${why}` : ''}`,
      detail: clip(`proposal ${d.proposal_id}\n${ref ? `proposed: ${ref.agent} ${ref.desc}\n` : ''}decision: ${d.status} by ${d.approver}\nreason: ${d.decision_reason || ''}`, MAX_DETAIL) };
  }
  onTeam(r) {
    if (!r || typeof r !== 'object') return null;
    const t = Date.parse(r.at) || Date.now();
    const key = `${r.ticker}|${r.side}`;
    const tickers = r.ticker ? [r.ticker] : [];
    if (r.type === 'fill') {
      const n = Number(r.contracts) || 0; const px = Number(r.price) || 0;
      const buy = String(r.action) === 'buy';
      const b = this.basis.get(key) || { cost: 0, qty: 0 };
      if (buy) { b.cost += n * px + (Number(r.fee) || 0); b.qty += n; this.basis.set(key, b); }
      let level = 'good';
      if (!buy && b.qty > 0) level = px >= b.cost / b.qty ? 'good' : 'bad';
      return { t, src: 'team', agent: 'Broker', level, conv: 'fill', pid: r.proposal_id, tickers,
        text: `${buy ? 'BOUGHT' : 'SOLD'} ${n} ${String(r.side).toUpperCase()} ${assetOf(r.ticker)} @ $${px.toFixed(2)}${r.by ? ` (${r.by})` : ''}`, detail: pretty(r) };
    }
    if (r.type === 'settle') {
      const b = this.basis.get(key);
      const payout = Number(r.payout) || 0;
      const net = b ? payout - b.cost : null;
      const won = payout > 0;
      const txt = net != null ? money(net) : won ? 'won' : 'lost';
      return { t, src: 'team', agent: 'Settle', level: net != null ? (net >= 0 ? 'good' : 'bad') : (won ? 'good' : 'bad'), conv: 'settle', tickers,
        text: `SETTLED ${assetOf(r.ticker)} ${String(r.side || '').toUpperCase()} x${r.contracts}: ${r.result || '?'} ${txt} (${r.ticker})`, detail: pretty(r) };
    }
    if (r.type === 'void' || r.type === 'adopt') {
      return { t, src: 'team', agent: 'Broker', level: 'dim', collapse: `team:${r.type}`, gapMs: 600000, tickers, item: `${r.ticker || ''} ${clip(r.reason, 90)}`,
        text: `${r.type} ${r.ticker || ''}`.trim(), detail: pretty(r) };
    }
    return null;
  }
}

// ---------------- 15m desk ----------------
/** fifteen-min.jsonl row -> event. Non-qualified candidates / "held" exits carry `collapse` keys. */
function parseDeskRow(r) {
  if (!r || typeof r !== 'object' || !r.kind) return null;
  const t = Date.parse(r.at) || Date.now();
  const tickers = r.ticker ? [r.ticker] : [];
  const side = String(r.side || '').toUpperCase();
  const a = assetOf(r.ticker);
  const base = { t, src: 'desk', agent: '15m', tickers, detail: pretty(r) };
  if (r.kind === 'candidate') {
    if (r.qualified) return { ...base, level: 'good', conv: 'research', text: `qualified ${side} ${a}: ask ${r.ask} edge ${Number(r.edge).toFixed(3)} (${Math.round(r.seconds_to_close)}s left)` };
    return { ...base, level: 'dim', collapse: `desk:${windowOf(r.ticker)}`, gapMs: 20 * 60000, windowName: windowOf(r.ticker), item: String(r.reason || 'no edge'), text: '', detail: undefined };
  }
  if (r.kind === 'attempt') return { ...base, level: r.filled ? 'good' : 'warn', conv: 'fill', pid: r.proposal_id, text: `attempt ${side} ${a} x${r.contracts}: ${r.filled ? `filled @ $${r.price}` : 'not filled'} - ${clip(r.result, 140)}` };
  if (r.kind === 'exit') {
    if (String(r.decision) === 'held') return { ...base, level: 'dim', collapse: `desk:exit:${windowOf(r.ticker)}`, gapMs: 20 * 60000, windowName: windowOf(r.ticker), exitRow: true, item: `held (${r.reason || ''})`, text: '', detail: undefined };
    return { ...base, level: r.filled ? 'good' : 'warn', conv: 'fill', pid: r.proposal_id, text: `exit ${a} ${side}: ${r.decision}${r.filled ? ` @ $${r.price}` : ''} - ${clip(r.reason, 100)}` };
  }
  if (r.kind === 'result') {
    const net = Number(r.net);
    return { ...base, level: net >= 0 ? 'good' : 'bad', conv: 'settle', pid: r.proposal_id, text: `RESULT ${a} ${side} x${r.contracts}: ${r.result} ${money(net)}` };
  }
  if (r.kind === 'shadow') return { ...base, level: 'dim', text: `shadow ${r.signal} ${side} ${a}: ${r.hit ? 'hit' : 'miss'} (${r.result})` };
  return null;
}

// ---------------- collapsing ----------------
/** Merges bursts of similar events into one updating row (same id, count++). */
class Collapser {
  constructor(gapMs = 120000) { this.gapMs = gapMs; this.rows = new Map(); this.n = 0; this.salt = Date.now().toString(36); }
  /** ev.collapse = key. Returns a new event object each call; the id is stable within one burst. */
  apply(ev, label) {
    const key = ev.collapse;
    if (!key) return ev;
    const cur = this.rows.get(key);
    const item = ev.item || ev.text;
    if (cur && ev.t - cur.last <= (ev.gapMs || this.gapMs) && ev.t >= cur.first - 1) {
      cur.count++; cur.last = Math.max(cur.last, ev.t);
      cur.items.set(item, (cur.items.get(item) || 0) + 1);
      for (const tk of ev.tickers || []) if (cur.tickers.size < 40) cur.tickers.add(tk);
      cur.ev = ev;
    } else {
      this.n++;
      this.rows.set(key, { id: `c${this.salt}${this.n}`, first: ev.t, last: ev.t, count: 1, items: new Map([[item, 1]]), tickers: new Set(ev.tickers || []), ev });
      if (this.rows.size > 400) this.rows.delete(this.rows.keys().next().value);
    }
    const c = this.rows.get(key);
    const out = { ...ev, id: c.id, key, t: c.last, count: c.count, tickers: [...c.tickers] };
    out.text = (label || defaultLabel)(out, c);
    out.detail = [...c.items.entries()].slice(-60).map(([k, v]) => (v > 1 ? `${v}x ${k}` : k)).join('\n');
    for (const k of ['collapse', 'item', 'gapMs', 'windowName', 'exitRow']) delete out[k];
    return out;
  }
}
function defaultLabel(ev, c) { return c.count > 1 ? `${c.count}x ${clip(c.ev.text, 110)}` : c.ev.text; }
/** Counter per 15-minute window for non-qualified candidates / held exits. */
function deskLabel(ev, c) {
  const last = [...c.items.keys()].pop();
  const noun = c.ev.exitRow ? 'exit checks (held)' : 'candidates, no entry';
  return `${c.ev.windowName || ''}: ${c.count} ${noun} - last: ${last}`.trim();
}
function orionLabel(ev, c) {
  const verb = ev.key === 'orion:rejected' ? 'rejected' : 'verified';
  const n = c.tickers.size || c.count;
  return `Orion ${verb} ${n} market${n === 1 ? '' : 's'} (${c.count} line${c.count === 1 ? '' : 's'})`;
}
/** Pick the label function by collapse key. */
function labelFor(key) { return /^desk:/.test(key) ? deskLabel : /^orion:/.test(key) ? orionLabel : defaultLabel; }

// ---------------- crew / hub diffing ----------------
const STATE_VERB = { RUNNING: 'started', VERIFYING: 'verifying', COMPLETED: 'completed', DONE: 'completed', MERGED: 'completed', BLOCKED: 'failed', FAILED: 'failed', READY: 'ready', QUEUED: 'queued', PAUSED: 'paused' };
/** prev: Map id -> state (null on the first poll). Returns { events, next }. */
function diffCrew(prev, tasks, nameOf = cap) {
  const next = new Map();
  const events = [];
  const now = Date.now();
  for (const tk of tasks || []) {
    if (!tk || !tk.id) continue;
    next.set(tk.id, tk.state);
    if (!prev) continue;
    const before = prev.get(tk.id);
    if (before === tk.state) continue;
    if (before === undefined && !['RUNNING', 'VERIFYING', 'BLOCKED'].includes(tk.state)) continue; // brand-new queued task is not news
    const verb = STATE_VERB[tk.state] || String(tk.state).toLowerCase();
    const level = verb === 'failed' ? 'bad' : verb === 'completed' ? 'good' : verb === 'verifying' ? 'warn' : 'info';
    events.push({ t: now, src: 'crew', agent: tk.assigned_agent ? nameOf(tk.assigned_agent) : 'Crew', level,
      text: `task ${tk.id} ${verb}${before ? ` (was ${before})` : ''}: ${clip(tk.title, 120)}`, detail: `${tk.id} ${tk.state} P${tk.priority} ${tk.project}\n${tk.title}` });
  }
  if (prev) {
    for (const [id, st] of prev) {
      if (!next.has(id) && ['RUNNING', 'VERIFYING'].includes(st)) events.push({ t: now, src: 'crew', agent: 'Crew', level: 'good', text: `task ${id} left the list (was ${st}, likely completed)` });
    }
  }
  return { events, next };
}

/** agents.json activity changes. prev: Map id -> "state|activity" (null on first poll). */
function diffHubAgents(prev, list) {
  const next = new Map();
  const events = [];
  const now = Date.now();
  for (const a of Array.isArray(list) ? list : []) {
    if (!a || !a.id) continue;
    const sig = `${a.state}|${a.activity}`;
    next.set(a.id, sig);
    if (prev && prev.get(a.id) !== sig) {
      events.push({ t: Date.parse(a.at) || now, src: 'hub', agent: cap(a.name || a.id), level: a.state === 'done' ? 'good' : a.state === 'blocked' ? 'bad' : 'info',
        text: `${a.state || 'update'}: ${clip(a.activity, 170)}`, detail: clip(JSON.stringify(a, null, 2), 2000) });
    }
  }
  return { events, next };
}

function parseDigest(r) {
  if (!r || typeof r !== 'object' || !r.text) return null;
  const tk = tickerOf(r.text);
  const packet = /^Research packet/i.test(r.text);
  return { t: Date.parse(r.at) || Date.now(), src: 'digest', agent: cap(r.source || 'Digest'), level: /alert/i.test(r.channel) ? 'warn' : 'info',
    conv: packet && tk ? 'research' : null, tickers: tk ? [tk] : [], text: `[${r.channel || 'digest'}] ${clip(r.text, 200)}`, detail: clip(r.text, 2000) };
}

function parseProvider(r) {
  if (!r || typeof r !== 'object' || !r.name) return null;
  const s = (Number(r.ms) / 1000).toFixed(1);
  return { t: Date.parse(r.at) || Date.now(), src: 'providers', agent: cap(r.name), level: r.ok ? 'dim' : 'bad',
    text: r.ok ? `answered by ${r.provider} in ${s}s` : `${r.provider} FAILED after ${s}s (order ${[].concat(r.order || []).join(' > ')})`, detail: clip(JSON.stringify(r), 600) };
}

/** "<ISO ts> text" line (claude.log, media logs). */
function parseStampedLine(line, src, agent) {
  const m = TS_RE.exec(String(line || '').trim());
  if (!m) return null;
  const level = /\b(fail|error|issues?)\b/i.test(m[2]) ? 'warn' : 'info';
  return { t: Date.parse(m[1]), src, agent, level, text: clip(m[2], 220), detail: m[2].length > 220 ? clip(m[2], 3000) : undefined, tickers: [] };
}
/** Plain log line without a timestamp. */
function parsePlainLine(line, src, agent, t) {
  const s = String(line || '').trim();
  if (!s) return null;
  return { t, src, agent, level: /\b(fail|error|exception)\b/i.test(s) ? 'bad' : 'info', text: clip(s, 220), detail: s.length > 220 ? clip(s, 3000) : undefined, tickers: [] };
}

/** onyx-signal.json -> [{asset, line, lean, fresh, ageSec}] */
function parseOnyx(j) {
  if (!j || !Array.isArray(j.assets)) return [];
  return j.assets.filter((a) => a && a.asset).map((a) => ({
    asset: String(a.asset), line: clip(a.line || a.lineSlow || '', 200), lean: (a.combined && a.combined.lean) || 'neutral', fresh: !!a.fresh, ageSec: a.ageSec,
  }));
}

/** f = { agents:Set(lowercase), srcs:Set, q:lowercase string }; an empty set means "all". */
function matches(ev, f) {
  if (f.agents && f.agents.size && !f.agents.has(String(ev.agent).toLowerCase())) return false;
  if (f.srcs && f.srcs.size && !f.srcs.has(ev.src)) return false;
  if (f.q) { const hay = `${ev.agent} ${ev.text} ${ev.detail || ''} ${(ev.tickers || []).join(' ')}`.toLowerCase(); if (!hay.includes(f.q)) return false; }
  return true;
}

/** Conversation view: events with a `conv` step grouped by ticker, most recently active group last. */
const CHAIN = new Set(['propose', 'decide', 'fill', 'settle']);
const STEP_ORDER = { research: 0, verify: 1, propose: 2, decide: 3, fill: 4, settle: 5 };
function buildConversation(events, maxGroups = 60) {
  const groups = new Map();
  for (const ev of events) {
    if (!ev.conv || !ev.tickers || !ev.tickers.length) continue;
    for (const tk of ev.tickers) {
      let g = groups.get(tk);
      if (!g) { g = { ticker: tk, steps: [], last: 0, outcome: null }; groups.set(tk, g); }
      g.steps.push(ev); g.last = Math.max(g.last, ev.t);
      if (ev.conv === 'settle') g.outcome = ev.level;
    }
  }
  // A conversation needs an agent-to-agent hand-off (propose/decide/fill/settle), not just research or verify noise.
  const out = [...groups.values()].filter((g) => g.steps.some((e) => CHAIN.has(e.conv))).sort((a, b) => a.last - b.last).slice(-maxGroups);
  for (const g of out) g.steps.sort((a, b) => (a.t - b.t) || ((STEP_ORDER[a.conv] || 0) - (STEP_ORDER[b.conv] || 0)));
  return out;
}

module.exports = {
  tickerOf, assetOf, windowOf, tagLoopLine, turnStartAgent, turnNameTime, parseTurn, describeProposal, ProposalLinker, parseDeskRow,
  Collapser, deskLabel, orionLabel, defaultLabel, labelFor, diffCrew, diffHubAgents, parseDigest, parseProvider, parseStampedLine, parsePlainLine,
  parseOnyx, matches, buildConversation, clip, cap, STEP_ORDER,
};
