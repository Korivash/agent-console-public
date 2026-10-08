'use strict';
// Pipeline Brain feed (main process). Follows the pipeline's own files by byte offset and merges
// them into one event stream for the renderer. Read-only, no network, zero LLM calls. Only files on
// the path allowlist are opened; the renderer never supplies a path.
const fs = require('fs');
const path = require('path');
const { buildAllowlist, isAllowed } = require('../shared/paths');
const { FileTail, parseJsonl } = require('../shared/tail');
const B = require('../shared/brain');

const CAP = 5000;
const FAST_MS = 2000;      // file tails: stat only unless the file grew
const SLOW_MS = 5000;      // directory scans, onyx, agents.json
const FLUSH_MS = 1000;
const TURN_BACKFILL = 12;
const MAX_TURN_READ = 64 * 1024;

class BrainFeed {
  constructor(cfg, onBatch, onOnyx) {
    this.cfg = cfg; this.onBatch = onBatch; this.onOnyx = onOnyx;
    this.events = []; this.index = new Map(); this.pending = new Map();
    this.n = 0; this.skipped = 0; this.timers = [];
    this.linker = new B.ProposalLinker(); this.collapser = new B.Collapser();
    this.tails = []; this.seenTurns = new Set(); this.turnsReady = false;
    this.crewPrev = null; this.hubPrev = null; this.hubMtime = 0; this.onyxMtime = 0; this.onyx = [];
    this.shopSeen = null; this.mediaTails = new Map(); this.salt = Date.now().toString(36);
    this.recentLoop = null;
  }
  get paths() { return { ...this.cfg.paths, hubAgents: this.cfg.hub.hubAgents, hubStatus: this.cfg.hub.hubStatus }; }
  /** Allowlist-checked, symlink-resolved path or null. */
  guard = (file) => {
    try {
      const allow = buildAllowlist(this.paths);
      if (!isAllowed(file, allow)) return null;
      const real = fs.realpathSync(file);
      return isAllowed(real, allow) ? real : null;
    } catch { return null; }
  };
  okDir(d) { return isAllowed(path.join(d, 'x'), buildAllowlist(this.paths)); }
  nameOf(crewId) {
    const id = String(crewId || '').toLowerCase();
    const a = (this.cfg.pipeline || []).concat(this.cfg.agents || []).find((x) => (x.crewId && x.crewId.toLowerCase() === id) || x.name.toLowerCase() === id);
    return a ? a.name : B.cap(crewId);
  }

  // ---- ring buffer ----
  emit(ev) {
    if (!ev) return;
    if (!ev.id) ev.id = `e${this.salt}${++this.n}`;
    if (!Number.isFinite(ev.t)) ev.t = Date.now();
    ev.agent = ev.agent || 'Loop';
    const at = this.index.get(ev.id);
    if (at) { Object.assign(at, ev); } else { this.index.set(ev.id, ev); this.events.push(ev); }
    this.pending.set(ev.id, at || ev);
    if (this.events.length > CAP + 250) {
      const drop = this.events.splice(0, this.events.length - CAP);
      for (const d of drop) { this.index.delete(d.id); this.pending.delete(d.id); }
    }
  }
  collapsed(ev) { return this.emit(this.collapser.apply(ev, B.labelFor(ev.collapse || ''))); }
  push(ev) { if (!ev) return; if (ev.collapse) this.collapsed(ev); else this.emit(ev); }
  snapshot() { return { events: this.events.slice().sort((a, b) => a.t - b.t), onyx: this.onyx, skipped: this.skipped }; }
  flush() {
    if (!this.pending.size) return;
    const batch = [...this.pending.values()].sort((a, b) => a.t - b.t);
    this.pending.clear();
    try { this.onBatch({ events: batch, skipped: this.skipped }); } catch { /* window gone */ }
  }

  // ---- line handlers ----
  onLoopLine(line, lastRef) {
    const tag = B.tagLoopLine(line);
    if (!tag) {
      const prev = lastRef.ev;
      if (prev && prev.src === 'loop' && !prev.collapse && (prev.detail || '').length < 2000) { prev.detail = `${prev.detail || ''}${prev.detail ? '\n' : ''}${line.trim()}`; this.emit(prev); }
      else this.skipped++;
      return;
    }
    const startAgent = tag.stage === 'thinking' ? B.turnStartAgent(tag.text) : null;
    const ev = { t: tag.t, src: 'loop', agent: tag.agent, level: tag.level, text: startAgent ? `${startAgent} thinking... ${tag.text.replace(/^\w+ (codex )?turn start\s*/i, '')}`.trim() : tag.text,
      detail: tag.text.length > 150 ? tag.text : '', tickers: tag.ticker ? [tag.ticker] : [], conv: tag.conv, collapse: tag.collapse, stage: tag.stage };
    if (tag.collapse) ev.item = tag.text.replace(/^\S+\s+/, '');
    lastRef.ev = null;
    if (ev.collapse) this.collapsed(ev); else { this.emit(ev); lastRef.ev = ev; }
  }
  mk(file, handler, opts) {
    const tail = new FileTail(file, this.guard, opts);
    const state = { tail, handler, ref: {} };
    this.tails.push(state);
    return state;
  }
  pollTail(s) {
    const { lines, skipped } = s.tail.poll();
    this.skipped += skipped;
    if (!lines.length) return;
    s.handler(lines, s.ref);
  }
  jsonl(fn) {
    return (lines) => { const { rows, skipped } = parseJsonl(lines); this.skipped += skipped; for (const r of rows) { try { this.push(fn(r)); } catch { this.skipped++; } } };
  }

  // ---- turns directory ----
  scanTurns() {
    const dir = this.paths.turnsDir;
    let names = [];
    try { if (!this.okDir(dir)) return; names = fs.readdirSync(dir); } catch { return; }
    const files = names.filter((n) => /^[a-z0-9]+-\d{4}-\d\d-\d\dT[\d-]+Z\.json$/i.test(n) && !this.seenTurns.has(n));
    if (!files.length) { this.turnsReady = true; return; }
    files.sort();
    // First scan: only the newest few for context. Later scans: everything new.
    const take = this.turnsReady ? files : files.slice(-TURN_BACKFILL);
    for (const n of files) this.seenTurns.add(n);
    for (const n of take) {
      const full = path.join(dir, n);
      try {
        const real = this.guard(full); if (!real) continue;
        const st = fs.statSync(real);
        const len = Math.min(st.size, MAX_TURN_READ);
        const fd = fs.openSync(real, 'r');
        let text = '';
        try { const b = Buffer.alloc(len); fs.readSync(fd, b, 0, len, 0); text = b.toString('utf8'); } finally { fs.closeSync(fd); }
        const ev = B.parseTurn(n, text, st.mtimeMs);
        if (ev) { delete ev.decisions; ev.id = `turn:${n}`; this.emit(ev); } else this.skipped++;
      } catch { this.skipped++; }
    }
    this.turnsReady = true;
  }

  // ---- json snapshot files ----
  statMtime(file) { try { const r = this.guard(file); return r ? fs.statSync(r).mtimeMs : 0; } catch { return 0; } }
  readJson(file) { try { const r = this.guard(file); return r ? JSON.parse(fs.readFileSync(r, 'utf8')) : null; } catch { this.skipped++; return null; } }
  pollOnyx() {
    const m = this.statMtime(this.paths.onyxSignal);
    if (!m || m === this.onyxMtime) return;
    this.onyxMtime = m;
    this.onyx = B.parseOnyx(this.readJson(this.paths.onyxSignal));
    try { this.onOnyx(this.onyx); } catch { /* ignore */ }
  }
  pollHubAgents() {
    const m = this.statMtime(this.paths.hubAgents);
    if (!m || m === this.hubMtime) return;
    this.hubMtime = m;
    const r = B.diffHubAgents(this.hubPrev, this.readJson(this.paths.hubAgents));
    this.hubPrev = r.next;
    for (const e of r.events) this.emit(e);
  }
  /** Called with the HubPoller's task list (it already runs `crew.mjs list` every 30 s; no extra process). */
  onCrew(tasks) {
    if (!Array.isArray(tasks) || !tasks.length && !this.crewPrev) return;
    const r = B.diffCrew(this.crewPrev, tasks, (id) => this.nameOf(id));
    this.crewPrev = r.next;
    for (const e of r.events) this.emit(e);
  }

  // ---- shop research + media logs ----
  scanShop() {
    const root = this.paths.shopResearch;
    const dirs = [root, path.join(root, 'opportunities')];
    const found = [];
    for (const d of dirs) {
      let names = [];
      try { if (!this.okDir(d)) continue; names = fs.readdirSync(d); } catch { continue; }
      for (const n of names) {
        if (!/\.(md|txt|json)$/i.test(n)) continue;
        try { const f = path.join(d, n); const st = fs.statSync(f); if (st.isFile()) found.push({ f, n, mtime: st.mtimeMs, size: st.size }); } catch { /* skip */ }
      }
    }
    const first = this.shopSeen === null;
    if (first) this.shopSeen = new Set();
    found.sort((a, b) => a.mtime - b.mtime);
    for (const x of found) {
      if (this.shopSeen.has(x.f)) continue;
      this.shopSeen.add(x.f);
      if (first && x !== found[found.length - 1] && x !== found[found.length - 2] && x !== found[found.length - 3]) continue; // only newest 3 as context
      let head = '';
      try { const real = this.guard(x.f); const fd = fs.openSync(real, 'r'); try { const b = Buffer.alloc(Math.min(2048, x.size)); fs.readSync(fd, b, 0, b.length, 0); head = b.toString('utf8'); } finally { fs.closeSync(fd); } } catch { /* ignore */ }
      const title = (/^#\s+(.+)$/m.exec(head) || [])[1];
      this.emit({ t: x.mtime, src: 'shop', agent: /opportunit/i.test(x.f) ? 'Sable' : 'Shop', level: 'info', id: `shop:${x.f}`,
        text: `new research file: ${x.n}${title ? ` - ${B.clip(title, 100)}` : ''}`, detail: head });
    }
  }
  scanMedia() {
    const dir = this.paths.mediaLogs;
    let names = [];
    try { if (!this.okDir(dir)) return; names = fs.readdirSync(dir).filter((n) => /\.log$/i.test(n)); } catch { return; }
    const withM = names.map((n) => { const f = path.join(dir, n); let m = 0; try { m = fs.statSync(f).mtimeMs; } catch { /* skip */ } return { n, f, m }; }).sort((a, b) => b.m - a.m).slice(0, 8);
    for (const x of withM) {
      if (this.mediaTails.has(x.f)) continue;
      const base = x.n.replace(/\.log$/i, '');
      this.mediaTails.set(x.f, this.mk(x.f, (lines) => {
        for (const l of lines.slice(-80)) { const ev = B.parseStampedLine(l, 'media', 'Media') || B.parsePlainLine(l, 'media', 'Media', Date.now()); if (ev) { ev.text = `[${base}] ${ev.text}`; this.emit(ev); } }
      }, { backfill: 8 * 1024 }));
    }
  }

  // ---- lifecycle ----
  start() {
    const p = this.paths;
    this.mk(p.loopLog, (lines, ref) => { for (const l of lines) this.onLoopLine(l, ref); });
    this.mk(path.join(p.turnsDir, 'providers.jsonl'), this.jsonl(B.parseProvider), { backfill: 8 * 1024 });
    this.mk(path.join(p.turnsDir, 'claude.log'), (lines) => { for (const l of lines) { const ev = B.parseStampedLine(l, 'lead', 'Claude'); if (ev) this.emit(ev); else this.skipped++; } }, { backfill: 12 * 1024 });
    this.mk(p.proposals, this.jsonl((r) => this.linker.onProposal(r)), { backfill: 24 * 1024 });
    this.mk(p.proposalDecisions, this.jsonl((r) => this.linker.onDecision(r)), { backfill: 16 * 1024 });
    this.mk(p.teamLog, this.jsonl((r) => this.linker.onTeam(r)), { backfill: 24 * 1024 });
    this.mk(p.fifteenMin, this.jsonl(B.parseDeskRow), { backfill: 32 * 1024 });
    this.mk(p.hubDigest, this.jsonl(B.parseDigest), { backfill: 12 * 1024 });
    const fast = () => { for (const s of this.tails.slice()) { try { this.pollTail(s); } catch { this.skipped++; } } };
    const slow = () => { try { this.scanTurns(); this.pollOnyx(); this.pollHubAgents(); this.scanShop(); this.scanMedia(); } catch { this.skipped++; } };
    fast(); slow();
    this.timers.push(setInterval(fast, FAST_MS), setInterval(slow, SLOW_MS), setInterval(() => this.flush(), FLUSH_MS));
  }
  stop() { for (const t of this.timers) clearInterval(t); this.timers = []; }
}

module.exports = { BrainFeed, CAP };
