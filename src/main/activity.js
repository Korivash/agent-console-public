'use strict';
// Read-only activity data for pipeline (non-terminal) agents. The renderer sends only
// an agent name and optionally a task id; every path is derived here and checked
// against the allowlist. Nothing in this file runs agents, Codex or Gemini.

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { buildAllowlist, isAllowed } = require('../shared/paths');
const { hubEntriesFor, statusEntryFor, currentTask, loopKeywords, filterLines } = require('../shared/activity');

const MAX_TAIL = 64 * 1024;
const TASK_ID_RE = /^T-[A-Za-z0-9-]+$/;
const SHOW_TTL_MS = 15000;

/**
 * Where a Gemini agent's latest research output lands: the `researchDirs` config key,
 * { "agentname": ["C:/path/a", "C:/path/b"] }. Every folder must sit under an allowlisted root
 * (paths.researchRoot or paths.researchFeed); anything else is ignored by tail().
 */
function researchDirs(agent, map) {
  if (!map || typeof map !== 'object') return [];
  const l = agent.name.toLowerCase();
  const k = Object.keys(map).find((n) => n.toLowerCase() === l);
  const v = k ? map[k] : null;
  return Array.isArray(v) ? v.filter((d) => typeof d === 'string' && d) : [];
}

class ActivityReader {
  constructor(cfg, hub) {
    this.cfg = cfg;
    this.hub = hub;
    this.showCache = new Map();
  }
  get paths() { return { ...this.cfg.paths, hubAgents: this.cfg.hub.hubAgents, hubStatus: this.cfg.hub.hubStatus }; }
  get allow() { return buildAllowlist(this.paths); }

  /** Last <=64KB of an allowlisted file as text, or null. Symlinks are resolved and re-checked. */
  tail(file, max = MAX_TAIL) {
    try {
      if (!isAllowed(file, this.allow)) return null;
      const real = fs.realpathSync(file);
      if (!isAllowed(real, this.allow)) return null;
      const st = fs.statSync(real);
      if (!st.isFile()) return null;
      const len = Math.min(st.size, Math.min(max, MAX_TAIL));
      const fd = fs.openSync(real, 'r');
      try {
        const buf = Buffer.alloc(len);
        fs.readSync(fd, buf, 0, len, st.size - len);
        return { text: buf.toString('utf8'), mtime: st.mtimeMs, size: st.size };
      } finally { fs.closeSync(fd); }
    } catch { return null; }
  }

  newestMarkdown(dirs) {
    let best = null;
    for (const d of dirs) {
      let names = [];
      try { if (!isAllowed(path.join(d, 'x'), this.allow)) continue; names = fs.readdirSync(d); } catch { continue; }
      for (const f of names) {
        if (!/\.(md|txt)$/i.test(f)) continue;
        const full = path.join(d, f);
        try { const st = fs.statSync(full); if (st.isFile() && (!best || st.mtimeMs > best.mtime)) best = { file: full, mtime: st.mtimeMs }; } catch { /* skip */ }
      }
    }
    return best;
  }

  /** runsRoot/<task>/<latest attempt>/ files for a task. */
  runFiles(taskId) {
    if (!TASK_ID_RE.test(taskId)) return [];
    const base = path.join(this.paths.runsRoot, taskId);
    let dir = base;
    try {
      const attempts = fs.readdirSync(base).filter((n) => /^\d+$/.test(n)).sort((a, b) => Number(b) - Number(a));
      if (attempts.length) dir = path.join(base, attempts[0]);
    } catch { return []; }
    const out = [];
    for (const f of ['out.md', 'test.log']) {
      const r = this.tail(path.join(dir, f));
      if (r) out.push({ label: `${taskId}/${path.basename(dir)}/${f}`, ...r });
    }
    return out;
  }

  show(taskId) {
    return new Promise((resolve) => {
      const tool = this.cfg.hub.crewTool;
      if (!TASK_ID_RE.test(taskId) || !tool || !fs.existsSync(tool)) return resolve(null);
      const hit = this.showCache.get(taskId);
      if (hit && Date.now() - hit.at < SHOW_TTL_MS) return resolve(hit.val);
      execFile('node', [tool, 'show', taskId], { timeout: 20000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
        let val = null;
        if (!err) {
          try {
            const j = JSON.parse(String(stdout));
            const t = j.task || {};
            val = {
              id: t.id, title: t.title, state: t.state, attempt: t.attempt, updated_at: t.updated_at, last_note: t.last_note || '',
              events: (j.events || []).slice(-8).map((e) => `${e.at} ${e.agent || ''} ${e.type || ''} ${e.detail || ''}`.trim()),
              failed: (j.events || []).some((e) => /fail/i.test(`${e.type} ${e.detail}`)) && t.state === 'BLOCKED',
            };
          } catch { val = null; }
        }
        this.showCache.set(taskId, { at: Date.now(), val });
        resolve(val);
      });
    });
  }

  async get(name, taskId) {
    const agent = (this.cfg.pipeline || []).find((a) => a.name === name);
    if (!agent) return { ok: false, error: 'unknown pipeline agent' };
    const p = this.paths;
    const all = (this.hub.rawTasks || []).filter((t) => t.assigned_agent && t.assigned_agent === agent.crewId);
    const active = ['RUNNING', 'VERIFYING', 'BLOCKED', 'READY', 'QUEUED'];
    const rank = (t) => { const i = active.indexOf(t.state); return i < 0 ? 9 : i; };
    const tasks = [...all].sort((a, b) => (rank(a) - rank(b)) || b.id.localeCompare(a.id)).slice(0, 12)
      .map(({ id, state, priority, project, title }) => ({ id, state, priority, project, title }));
    const chosen = all.find((t) => t.id === taskId) || currentTask(all) || all.slice().sort((a, b) => b.id.localeCompare(a.id))[0] || null;
    const out = {
      ok: true, name, at: Date.now(), tasks, selectedTask: chosen ? chosen.id : null, show: null,
      hub: hubEntriesFor(name, this.hub.hubList, 5),
      status: statusEntryFor(agent, this.hub.statusJson),
      runLogs: [], loop: null, research: null, budget: null,
    };
    if (chosen) out.show = await this.show(chosen.id);
    if (agent.adapter === 'codex-worktree' && chosen) out.runLogs = this.runFiles(chosen.id);
    const kw = loopKeywords(agent, this.cfg.loopKeywords);
    if (kw) {
      const r = this.tail(p.loopLog);
      out.loop = { file: p.loopLog, keywords: kw, lines: r ? filterLines(r.text, kw, 60) : [], missing: !r };
    }
    if (agent.provider === 'Gemini') {
      const nm = this.newestMarkdown(researchDirs(agent, this.cfg.researchDirs));
      if (nm) { const r = this.tail(nm.file); if (r) out.research = { file: nm.file, mtime: nm.mtime, text: r.text }; }
      const b = this.tail(p.geminiBudget, 4096);
      if (b) out.budget = { file: p.geminiBudget, text: b.text };
    } else if (agent.adapter === 'codex-turn') {
      const b = this.tail(p.codexBudget, 4096);
      if (b) out.budget = { file: p.codexBudget, text: b.text };
    }
    return out;
  }
}

module.exports = { ActivityReader, researchDirs, MAX_TAIL };
