'use strict';
(function (root) {
// Pipeline Guardian: pure evaluators and parsers. Main collects facts (file mtimes, log tails, pm2 jlist,
// scheduled tasks, HTTP probes, crew tasks, PTY state) and this module turns them into a status per
// component. No system calls here, so every threshold is unit-testable with fixtures. Zero LLM calls.
//
// status: ok | warn | bad | unknown

const MIN = 60 * 1000;
const RANK = { ok: 0, unknown: 1, warn: 2, bad: 3 };

function worst(statuses) { let w = 'ok'; for (const s of statuses) if ((RANK[s] || 0) > RANK[w]) w = s; return w; }
function ageMin(thenMs, now) { const ms = now - thenMs; return Number.isFinite(ms) ? Math.max(0, Math.round(ms / MIN)) : null; }
function ageText(min) {
  if (min == null) return 'unknown';
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60); const m = min % 60;
  if (h < 24) return `${h} h ${m} min ago`;
  return `${Math.floor(h / 24)} d ${h % 24} h ago`;
}

// ---- file-age: a log/heartbeat file that must keep changing ----
function evalFileAge(def, fact, now) {
  if (!fact || !fact.exists || !Number.isFinite(fact.mtimeMs)) return { status: 'bad', age: null, detail: `missing: ${def.path}` };
  const age = ageMin(fact.mtimeMs, now);
  const stale = Number(def.staleMin) || 10;
  const warn = Number(def.warnMin) || Math.max(1, Math.round(stale / 2));
  const status = age >= stale ? 'bad' : age >= warn ? 'warn' : 'ok';
  return { status, age, detail: status === 'ok' ? `updated ${ageText(age)}` : `no update for ${ageText(age).replace(' ago', '')} (limit ${stale} min)` };
}

// ---- media logs: <dir>/{step}-YYYY-MM-DD.log (one log per scheduled step) ----
const END_RE = /^\[([^\]]+)\]\s+END\s+step=(\S+)\s+exit=(-?\d+)/;
const BEGIN_RE = /^\[([^\]]+)\]\s+BEGIN\s+step=(\S+)/;
/** PowerShell `*>>` appends UTF-16 fragments: strip NUL bytes before scanning for BEGIN/END lines. */
function parseMediaLog(text) {
  const clean = String(text || '').replace(/\u0000/g, '');
  let last = null; let begins = 0; let ends = 0; let lastBeginAt = null;
  for (const raw of clean.split(/\r?\n/)) {
    const line = raw.trim();
    const e = END_RE.exec(line);
    if (e) { ends++; last = { at: e[1], step: e[2], exit: Number(e[3]) }; continue; }
    const b = BEGIN_RE.exec(line);
    if (b) { begins++; lastBeginAt = b[1]; }
  }
  return { last, begins, ends, running: begins > ends, lastBeginAt };
}
function localDate(now, offsetDays = 0) {
  const d = new Date(now); d.setDate(d.getDate() + offsetDays);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function mediaLogName(step, now, offsetDays = 0) { return `${step}-${localDate(now, offsetDays)}.log`; }
function minutesOfDay(hhmm) { const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '')); return m ? Number(m[1]) * 60 + Number(m[2]) : null; }
/**
 * facts: { [step]: { exists, text } } for today's file of each step in def.steps ([{ name, due: 'HH:MM' }]).
 * Missing file after its first due time of the day = bad; before it = ok ("not due yet"); non-zero exit = bad.
 */
function evalMediaLogs(def, facts, now) {
  const d = new Date(now); const nowMin = d.getHours() * 60 + d.getMinutes();
  const steps = [];
  for (const s of def.steps || []) {
    const name = typeof s === 'string' ? s : s.name;
    const due = typeof s === 'string' ? null : minutesOfDay(s.due);
    const f = (facts || {})[name];
    if (!f || !f.exists) {
      const notDue = due != null && nowMin < due;
      steps.push({ step: name, status: notDue ? 'ok' : 'bad', detail: notDue ? `not due before ${s.due}` : `no log today (${mediaLogName(name, now)})`, exit: null, age: null });
      continue;
    }
    const p = parseMediaLog(f.text);
    if (!p.last) { steps.push({ step: name, status: p.running ? 'ok' : 'warn', detail: p.running ? 'running' : 'no END line yet', exit: null, age: null }); continue; }
    const at = Date.parse(p.last.at); const age = Number.isFinite(at) ? ageMin(at, now) : null;
    const bad = p.last.exit !== 0;
    steps.push({ step: name, status: bad ? 'bad' : 'ok', detail: `${bad ? 'FAILED' : 'ok'} exit=${p.last.exit} ${ageText(age)}${p.running ? ' (running again)' : ''}`, exit: p.last.exit, age });
  }
  const status = worst(steps.map((s) => s.status));
  const failed = steps.filter((s) => s.status === 'bad').map((s) => s.step);
  return { status, steps, age: Math.min(...steps.map((s) => (s.age == null ? Infinity : s.age))) === Infinity ? null : Math.min(...steps.map((s) => (s.age == null ? Infinity : s.age))), detail: failed.length ? `${failed.join(', ')} failed or missing` : steps.map((s) => `${s.step} ${s.detail}`).join('; ') };
}

// ---- pm2 jlist ----
function parsePm2(jsonText) {
  let list; try { list = JSON.parse(String(jsonText || '')); } catch { return null; }
  if (!Array.isArray(list)) return null;
  return list.map((p) => { const env = (p && p.pm2_env) || {}; return { name: p && p.name, status: env.status || 'unknown', restarts: Number(env.restart_time) || 0, uptimeMs: Number(env.pm_uptime) || null, pid: p && p.pid }; });
}
function evalPm2(def, list, now) {
  if (!Array.isArray(list)) return { status: 'unknown', detail: 'pm2 jlist unavailable', apps: [] };
  const apps = [];
  for (const name of def.apps || []) {
    const p = list.find((x) => x.name === name);
    if (!p) { apps.push({ name, status: 'bad', detail: 'not in pm2' }); continue; }
    const online = p.status === 'online';
    const up = p.uptimeMs ? ageText(ageMin(p.uptimeMs, now)).replace(' ago', '') : '';
    apps.push({ name, status: online ? 'ok' : 'bad', detail: online ? `online${up ? ` for ${up}` : ''}, ${p.restarts} restarts` : p.status, pm2: p.status, restarts: p.restarts });
  }
  const down = apps.filter((a) => a.status !== 'ok');
  return { status: worst(apps.map((a) => a.status)), apps, detail: down.length ? down.map((a) => `${a.name}: ${a.detail}`).join('; ') : `${apps.length} apps online` };
}

// ---- Windows scheduled tasks (Get-ScheduledTask | ConvertTo-Json) ----
const RESULT_OK = new Set([0, 267009]); // 0 = success, 0x41301 = currently running
const RESULT_WARN = new Set([267011, 267014]); // 0x41303 never run, 0x41306 terminated by user
function parseSchedTasks(jsonText) {
  let v; try { v = JSON.parse(String(jsonText || '')); } catch { return null; }
  const list = Array.isArray(v) ? v : v && typeof v === 'object' ? [v] : null;
  if (!list) return null;
  return list.filter((t) => t && t.TaskName).map((t) => ({ name: String(t.TaskName), state: String(t.State || ''), lastResult: Number(t.LastTaskResult), lastRun: t.LastRunTime || null, nextRun: t.NextRunTime || null }));
}
function matchesTask(name, def) {
  if ((def.names || []).includes(name)) return true;
  return (def.prefixes || []).some((p) => name.startsWith(p));
}
function evalSchedTasks(def, list) {
  if (!Array.isArray(list)) return { status: 'unknown', detail: 'scheduled task query unavailable', tasks: [] };
  const tasks = [];
  for (const name of def.names || []) if (!list.some((t) => t.name === name)) tasks.push({ name, status: 'bad', detail: 'task not found' });
  for (const t of list) {
    if (!matchesTask(t.name, def)) continue;
    const r = t.lastResult;
    const status = t.state === 'Disabled' ? 'bad' : RESULT_OK.has(r) ? 'ok' : RESULT_WARN.has(r) ? 'warn' : 'bad';
    const hex = Number.isFinite(r) ? `0x${(r >>> 0).toString(16).toUpperCase()}` : '?';
    tasks.push({ name: t.name, status, detail: t.state === 'Disabled' ? 'disabled' : status === 'ok' ? (r === 0 ? 'last run ok' : 'running') : `last result ${r} (${hex})`, lastResult: r, state: t.state, lastRun: t.lastRun, nextRun: t.nextRun });
  }
  const bad = tasks.filter((t) => t.status !== 'ok');
  return { status: worst(tasks.map((t) => t.status)), tasks, detail: bad.length ? bad.map((t) => `${t.name}: ${t.detail}`).join('; ') : `${tasks.length} tasks ok` };
}

// ---- HTTP probe ----
function evalHttp(def, fact) {
  if (!fact) return { status: 'unknown', detail: 'not probed yet' };
  if (fact.error) return { status: 'bad', detail: `${def.url}: ${fact.error}` };
  const code = Number(fact.status) || 0;
  if (code < 200 || code >= 400) return { status: 'bad', detail: `${def.url}: HTTP ${code}` };
  if (def.expect === 'health-json') {
    let j = null; try { j = JSON.parse(fact.body); } catch { /* not json */ }
    if (!j || j.ok !== true) return { status: 'bad', detail: `health ok=${j ? j.ok : 'unparsable'}` };
    const ready = !j.bot || j.bot.ready === true;
    const clusters = Array.isArray(j.clusters) ? j.clusters : [];
    const unhealthy = clusters.filter((c) => c && c.status && c.status !== 'healthy').length;
    const status = !ready ? 'bad' : unhealthy ? 'warn' : 'ok';
    return { status, detail: `ok, ${ready ? 'ready' : 'NOT ready'}${clusters.length ? `, ${clusters.length - unhealthy}/${clusters.length} clusters healthy` : ''}` };
  }
  return { status: 'ok', detail: `HTTP ${code}` };
}

// ---- crew board: READY tasks waiting too long, RUNNING tasks without progress ----
function taskAge(t, field, now) { const ts = Date.parse(t[field] || ''); return Number.isFinite(ts) ? ageMin(ts, now) : null; }
function evalCrewBoard(def, tasks, now) {
  if (!Array.isArray(tasks)) return { status: 'unknown', detail: 'crew board unavailable', items: [] };
  const readyWait = Number(def.readyWaitMin) || 60; const runningStale = Number(def.runningStaleMin) || 60;
  const items = [];
  let timestamps = false;
  for (const t of tasks) {
    const upd = taskAge(t, 'updated_at', now);
    if (upd != null) timestamps = true;
    if (t.state === 'READY' && upd != null && upd >= readyWait) items.push({ id: t.id, state: t.state, agent: t.assigned_agent, age: upd, status: 'warn', detail: `READY for ${ageText(upd).replace(' ago', '')}, nobody picked it up` });
    if (t.state === 'RUNNING' && upd != null && upd >= runningStale) items.push({ id: t.id, state: t.state, agent: t.assigned_agent, age: upd, status: 'bad', detail: `RUNNING with no update for ${ageText(upd).replace(' ago', '')}` });
  }
  const ready = tasks.filter((t) => t.state === 'READY').length; const running = tasks.filter((t) => t.state === 'RUNNING').length;
  const base = `${running} running, ${ready} ready, ${tasks.filter((t) => t.state === 'BLOCKED').length} blocked`;
  if (!timestamps && tasks.length) return { status: 'unknown', items, detail: `${base} (no timestamps: configure sources.crewStore for ages)` };
  return { status: items.length ? worst(items.map((i) => i.status)) : 'ok', items, detail: items.length ? `${items.length} stuck: ${items.map((i) => `${i.id} ${i.detail}`).join('; ')}` : base };
}

// ---- console agent panes ----
/**
 * pane: { running, status (pty status), lastOutputAt (ms), hasTask, exitCode, crashLoop }
 * An agent is "asleep" when it has an open task but produced no output for asleepMin minutes.
 */
function agentPaneState(pane, now, asleepMin = 20) {
  const p = pane || {};
  const quiet = Number.isFinite(p.lastOutputAt) ? ageMin(p.lastOutputAt, now) : null;
  if (p.crashLoop) return { state: 'crash-loop', status: 'bad', quietMin: quiet, detail: `exited ${p.crashLoop.count} times in a row; auto-restart paused ${p.crashLoop.backoffMin} min` };
  if (!p.running) return { state: 'off', status: p.hasTask ? 'bad' : 'warn', quietMin: null, detail: p.hasTask ? 'not running but has an open task' : (p.exitCode != null && p.exitCode !== 0 ? `exited (code ${p.exitCode})` : 'not running') };
  if (p.status === 'limited') return { state: 'limited', status: 'bad', quietMin: quiet, detail: 'provider limit / login problem' };
  if (p.status === 'waiting') return { state: 'needs-you', status: 'warn', quietMin: quiet, detail: `waiting for an answer${quiet != null ? ` (${ageText(quiet)})` : ''}` };
  if (p.hasTask && quiet != null && quiet >= asleepMin) return { state: 'asleep', status: 'warn', quietMin: quiet, detail: `has a task but no output for ${ageText(quiet).replace(' ago', '')}` };
  return { state: p.status === 'working' ? 'working' : 'awake', status: 'ok', quietMin: quiet, detail: quiet == null ? 'running' : `last output ${ageText(quiet)}` };
}

/** Opt-in auto-wake: at most one nudge per agent per minIntervalMs (default 30 min). */
class AutoWake {
  constructor(minIntervalMs = 30 * MIN) { this.minIntervalMs = minIntervalMs; this.last = new Map(); }
  canWake(name, now = Date.now()) { const t = this.last.get(name); return t == null || now - t >= this.minIntervalMs; }
  record(name, now = Date.now()) { this.last.set(name, now); }
  /** Returns true (and records) when a nudge is allowed now. */
  tryWake(name, now = Date.now()) { if (!this.canWake(name, now)) return false; this.record(name, now); return true; }
  lastWake(name) { return this.last.get(name) || null; }
}

/** CPU over `limitPct` continuously for `holdMs` (samples outside the window are dropped). */
class CpuWindow {
  constructor({ limitPct = 85, holdMs = 5 * MIN } = {}) { this.limitPct = limitPct; this.holdMs = holdMs; this.samples = []; }
  sample(pct, now = Date.now()) {
    if (!Number.isFinite(pct)) return;
    this.samples.push({ pct, at: now });
    this.samples = this.samples.filter((s) => now - s.at <= this.holdMs + 1000);
  }
  current() { return this.samples.length ? this.samples[this.samples.length - 1].pct : null; }
  alarm(now = Date.now()) {
    const s = this.samples.filter((x) => now - x.at <= this.holdMs);
    if (s.length < 2 || now - s[0].at < this.holdMs * 0.9) return false; // not enough history yet
    return s.every((x) => x.pct > this.limitPct);
  }
}
/** Percent busy between two os.cpus() snapshots. */
function cpuPercentFromCpus(prev, cur) {
  if (!Array.isArray(prev) || !Array.isArray(cur) || prev.length !== cur.length || !cur.length) return null;
  let idle = 0, total = 0;
  for (let i = 0; i < cur.length; i++) {
    const a = prev[i].times, b = cur[i].times;
    for (const k of Object.keys(b)) total += b[k] - a[k];
    idle += b.idle - a.idle;
  }
  return total > 0 ? Math.round((1 - idle / total) * 100) : null;
}

/** Crash-loop detection with backoff: N unrequested non-zero exits inside windowMs pause automatic restarts. */
class CrashLoop {
  constructor({ maxExits = 3, windowMs = 10 * MIN, baseBackoffMs = 10 * MIN, maxBackoffMs = 60 * MIN } = {}) {
    Object.assign(this, { maxExits, windowMs, baseBackoffMs, maxBackoffMs }); this.exits = new Map();
  }
  exit(name, { requested = false, exitCode = 0 } = {}, now = Date.now()) {
    if (requested) { this.exits.delete(name); return this.info(name, now); }
    if (exitCode === 0) { this.exits.delete(name); return this.info(name, now); }
    const list = (this.exits.get(name) || []).filter((t) => now - t <= this.windowMs);
    list.push(now); this.exits.set(name, list);
    return this.info(name, now);
  }
  clear(name) { this.exits.delete(name); }
  info(name, now = Date.now()) {
    const list = (this.exits.get(name) || []).filter((t) => now - t <= this.windowMs);
    const count = list.length;
    if (count < this.maxExits) return { count, inLoop: false, backoffUntil: null, backoffMin: 0 };
    const backoff = Math.min(this.maxBackoffMs, this.baseBackoffMs * 2 ** (count - this.maxExits));
    const until = list[list.length - 1] + backoff;
    return { count, inLoop: until > now, backoffUntil: until, backoffMin: Math.round(backoff / MIN) };
  }
  /** Automatic starts (boot autostart, auto-wake) must wait while inLoop; manual buttons are never blocked. */
  blocked(name, now = Date.now()) { return this.info(name, now).inLoop; }
}

/** Banner alerts from global facts. */
function buildAlerts({ emergency, killExists, cpu, cpuAlarm, diskFreeBytes, diskMinBytes = 5 * 1024 ** 3, crashLoops = [], components = [] } = {}) {
  const out = [];
  if (emergency && emergency.active) out.push({ level: 'bad', key: 'emergency', text: `EMERGENCY mode is active since ${emergency.since || '?'}: ${(emergency.reasons || []).join('; ') || 'no reason recorded'} (alerts.emergencyFile)` });
  if (killExists) out.push({ level: 'bad', key: 'kill', text: 'Kill switch file is set (alerts.killFile): automated jobs that honor it are paused.' });
  if (cpuAlarm) out.push({ level: 'warn', key: 'cpu', text: `CPU above 85% for 5 minutes (now ${cpu}%): the owner's RDP session suffers; pause heavy jobs.` });
  if (Number.isFinite(diskFreeBytes) && diskFreeBytes < diskMinBytes) out.push({ level: 'warn', key: 'disk', text: `Low disk: ${(diskFreeBytes / 1024 ** 3).toFixed(1)} GB free on the system drive.` });
  for (const c of crashLoops) out.push({ level: 'bad', key: `crash:${c.name}`, text: `${c.name} is crash-looping (${c.count} exits); automatic restarts paused ${c.backoffMin} min. Check its folder and CLI.` });
  const red = components.filter((c) => c.status === 'bad');
  if (red.length) out.push({ level: 'bad', key: 'components', text: `Pipeline: ${red.map((c) => c.label || c.id).join(', ')} ${red.length === 1 ? 'is' : 'are'} down or stale. Open the Guardian tab.` });
  return out;
}

const api = {
  MIN, RANK, worst, ageMin, ageText,
  evalFileAge, parseMediaLog, mediaLogName, localDate, evalMediaLogs,
  parsePm2, evalPm2, parseSchedTasks, evalSchedTasks, evalHttp, evalCrewBoard,
  agentPaneState, AutoWake, CpuWindow, cpuPercentFromCpus, CrashLoop, buildAlerts,
};
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.GuardianShared = api;
})(typeof window !== 'undefined' ? window : globalThis);
