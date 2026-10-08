'use strict';
// Pipeline Guardian (main process): collects read-only facts for every component in config/guardian.json,
// evaluates them with ../shared/guardian, pushes a snapshot to the renderer, writes it to the hub
// (the configured `output` file) once a minute and, only for agents the owner opted in, types a nudge into
// a sleeping agent's terminal at most once per 30 minutes. It never restarts a service.

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execFile } = require('child_process');
const { EventEmitter } = require('events');
const G = require('../shared/guardian');
const { resolveExe } = require('../shared/exe');
const log = require('./log');

const DEFAULTS = { tickSec: 60, agents: { asleepMin: 20, wakeMessage: 'Check your task.md and continue your assigned job.', autoWakeMinIntervalMin: 30 }, alerts: {}, sources: {}, components: [] };
const CPU_SAMPLE_MS = 10000;

function loadGuardianConfig(file) {
  let raw = {};
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { log.error(`guardian config ${file}`, e); }
  const cfg = { ...DEFAULTS, ...raw, agents: { ...DEFAULTS.agents, ...(raw.agents || {}) }, alerts: { ...(raw.alerts || {}) }, sources: { ...(raw.sources || {}) } };
  cfg.components = (Array.isArray(raw.components) ? raw.components : []).filter((c) => c && c.id && c.type).map((c) => ({ ...c, everySec: Number(c.everySec) || cfg.tickSec || 60 }));
  return cfg;
}

function statFile(p) { try { const st = fs.statSync(p); return { exists: st.isFile(), mtimeMs: st.mtimeMs, size: st.size }; } catch { return { exists: false, mtimeMs: null }; } }
function tailText(p, max = 32 * 1024) {
  try {
    const st = fs.statSync(p); if (!st.isFile()) return null;
    const len = Math.min(st.size, max); const fd = fs.openSync(p, 'r');
    try { const buf = Buffer.alloc(len); fs.readSync(fd, buf, 0, len, st.size - len); return buf.toString('utf8'); } finally { fs.closeSync(fd); }
  } catch { return null; }
}
function httpProbe(url, timeoutMs = 4000) {
  return new Promise((resolve) => {
    let done = false; const finish = (v) => { if (!done) { done = true; resolve(v); } };
    try {
      const req = http.get(url, { timeout: timeoutMs, headers: { accept: 'application/json, text/html' } }, (res) => {
        let body = ''; res.setEncoding('utf8');
        res.on('data', (d) => { if (body.length < 256 * 1024) body += d; });
        res.on('end', () => finish({ status: res.statusCode, body }));
      });
      req.on('timeout', () => { req.destroy(new Error('timeout')); });
      req.on('error', (e) => finish({ error: e.message }));
    } catch (e) { finish({ error: e.message }); }
  });
}
function run(file, args, timeout = 20000, extra = {}) {
  return new Promise((resolve) => {
    try { execFile(file, args, { timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024, ...extra }, (err, stdout) => resolve({ err, stdout: String(stdout || '') })); } catch (e) { resolve({ err: e, stdout: '' }); }
  });
}
async function pm2List() {
  const exe = resolveExe('pm2');
  if (!exe.found) return null;
  // pm2 is an npm .cmd shim: Node refuses to spawn .cmd/.bat without a shell (EINVAL). The path is quoted, the only argument is fixed.
  const batch = /\.(cmd|bat)$/i.test(exe.file);
  const r = await run(batch ? `"${exe.file}"` : exe.file, ['jlist'], 20000, batch ? { shell: true } : {});
  if (r.err) return null;
  // pm2 may print update notices before the JSON array.
  const i = r.stdout.indexOf('['); return i >= 0 ? G.parsePm2(r.stdout.slice(i)) : null;
}
const PS_TASKS = 'Get-ScheduledTask | Where-Object { $_.TaskName -like \'AgentConsole*\' } | ForEach-Object { $i = $_ | Get-ScheduledTaskInfo; [pscustomobject]@{ TaskName = $_.TaskName; State = [string]$_.State; LastRunTime = [string]$i.LastRunTime; LastTaskResult = $i.LastTaskResult; NextRunTime = [string]$i.NextRunTime } } | ConvertTo-Json -Compress';
async function schedTasks(filter) {
  const script = filter ? PS_TASKS.replace("$_.TaskName -like 'AgentConsole*'", filter) : PS_TASKS;
  const r = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], 40000);
  return r.err ? null : G.parseSchedTasks(r.stdout);
}
/** `-like` filter for every component's names/prefixes so one PowerShell call serves all sched-tasks components. */
function schedFilter(components) {
  const parts = [];
  for (const c of components) {
    for (const n of c.names || []) parts.push(`$_.TaskName -eq '${String(n).replace(/'/g, "''")}'`);
    for (const p of c.prefixes || []) parts.push(`$_.TaskName -like '${String(p).replace(/'/g, "''")}*'`);
  }
  return parts.length ? parts.join(' -or ') : null;
}
function diskFree(p) { try { const s = fs.statfsSync(p); return Number(s.bavail) * Number(s.bsize); } catch { return null; } }
function readJson(p) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } }

class Guardian extends EventEmitter {
  /**
   * opts: { configFile, outputFile (overrides config output), ptys, hub, crewDocs, agents: () => cfg.agents,
   *         settings: () => settings (autoWake map), testMode, probes (injectable for tests) }
   */
  constructor(opts) {
    super();
    this.opts = opts;
    this.cfg = loadGuardianConfig(opts.configFile);
    this.outputFile = opts.outputFile || this.cfg.output || '';
    this.testMode = !!opts.testMode;
    this.probes = { statFile, tailText, httpProbe, pm2List, schedTasks, diskFree, readJson, cpus: () => os.cpus(), ...(opts.probes || {}) };
    this.autoWake = new G.AutoWake((Number(this.cfg.agents.autoWakeMinIntervalMin) || 30) * G.MIN);
    this.cpu = new G.CpuWindow({ limitPct: Number(this.cfg.alerts.cpuLimitPct) || 85, holdMs: (Number(this.cfg.alerts.cpuHoldMin) || 5) * G.MIN });
    this.lastRun = new Map(); // component id -> last probe time
    this.results = new Map(); // component id -> last evaluation
    this.snapshot = { at: null, overall: 'unknown', components: [], agents: [], alerts: [], cpu: null, wakes: [] };
    this.wakes = []; // recent nudges (manual + auto)
    this.timer = null; this.cpuTimer = null; this.prevCpus = null; this.busy = false;
  }
  start() {
    this.sampleCpu();
    this.cpuTimer = setInterval(() => this.sampleCpu(), CPU_SAMPLE_MS);
    if (this.cpuTimer.unref) this.cpuTimer.unref();
    this.tick().catch((e) => log.error('guardian tick', e));
    this.timer = setInterval(() => this.tick().catch((e) => log.error('guardian tick', e)), (Number(this.cfg.tickSec) || 60) * 1000);
  }
  stop() { if (this.timer) clearInterval(this.timer); if (this.cpuTimer) clearInterval(this.cpuTimer); this.timer = this.cpuTimer = null; }
  sampleCpu(now = Date.now()) {
    const cur = this.probes.cpus();
    if (this.prevCpus) { const pct = G.cpuPercentFromCpus(this.prevCpus, cur); if (pct != null) this.cpu.sample(pct, now); }
    this.prevCpus = cur;
  }

  async probe(c, now, shared) {
    switch (c.type) {
      case 'file-age': return G.evalFileAge(c, this.probes.statFile(c.path), now);
      case 'media-logs': {
        const facts = {};
        for (const s of c.steps || []) { const name = typeof s === 'string' ? s : s.name; const file = path.join(c.dir, G.mediaLogName(name, now)); const st = this.probes.statFile(file); facts[name] = { exists: st.exists, text: st.exists ? this.probes.tailText(file) : '' }; }
        return G.evalMediaLogs(c, facts, now);
      }
      case 'pm2': { if (shared.pm2 === undefined) shared.pm2 = await this.probes.pm2List(); return G.evalPm2(c, shared.pm2, now); }
      case 'sched-tasks': { if (shared.sched === undefined) shared.sched = await this.probes.schedTasks(schedFilter(this.cfg.components.filter((x) => x.type === 'sched-tasks'))); return G.evalSchedTasks(c, shared.sched); }
      case 'http': return G.evalHttp(c, await this.probes.httpProbe(c.url));
      case 'crew-board': {
        const docs = this.opts.crewDocs ? await this.opts.crewDocs.tasks(now) : null;
        const tasks = docs && docs.docs ? docs.docs : (this.opts.hub && this.opts.hub.rawTasks) || null;
        return G.evalCrewBoard(c, tasks, now);
      }
      default: return { status: 'unknown', detail: `unknown component type ${c.type}` };
    }
  }

  agentRows(now) {
    const agents = (this.opts.agents && this.opts.agents()) || [];
    const snap = this.opts.ptys ? this.opts.ptys.snapshot() : {};
    const tasks = (this.opts.hub && this.opts.hub.last) || {};
    const settings = (this.opts.settings && this.opts.settings()) || {};
    const autoWake = settings.autoWake && typeof settings.autoWake === 'object' ? settings.autoWake : {};
    const asleepMin = Number(this.cfg.agents.asleepMin) || 20;
    return agents.map((a) => {
      const s = snap[a.name] || {};
      const info = tasks[a.name] || {};
      const hasTask = !!(info.task && ['RUNNING', 'READY'].includes(info.task.state));
      const pane = { running: s.status && s.status !== 'stopped', status: s.status || 'stopped', lastOutputAt: s.lastOutputAt ? Date.parse(s.lastOutputAt) : null, hasTask, exitCode: s.exitCode, crashLoop: s.crashLoop && s.crashLoop.inLoop ? s.crashLoop : null };
      const ev = G.agentPaneState(pane, now, asleepMin);
      return { name: a.name, group: a.group || '', lead: a.group === 'Lead', ...ev, task: info.task ? `${info.task.id} ${info.task.state}` : '', autoWake: autoWake[a.name] === true, lastWake: this.autoWake.lastWake(a.name), canWake: pane.running && !pane.crashLoop, pid: s.pid || null };
    });
  }

  async tick(now = Date.now()) {
    if (this.busy) return this.snapshot; this.busy = true;
    try {
      const shared = {};
      for (const c of this.cfg.components) {
        const last = this.lastRun.get(c.id) || 0;
        if (this.results.has(c.id) && now - last < c.everySec * 1000 - 500) continue;
        let r;
        try { r = await this.probe(c, now, shared); } catch (e) { r = { status: 'unknown', detail: `probe failed: ${e.message}` }; }
        this.results.set(c.id, { id: c.id, label: c.label || c.id, team: c.team || '', type: c.type, restart: c.restart || '', autoRestart: false, checkedAt: new Date(now).toISOString(), ...r });
        this.lastRun.set(c.id, now);
      }
      const components = this.cfg.components.map((c) => this.results.get(c.id)).filter(Boolean);
      let agents = this.agentRows(now);
      // Nudge first so the snapshot (and the hub file) already lists a nudge made in this tick.
      if (!this.testMode) this.autoWakeTick(agents, now);
      agents = agents.map((a) => ({ ...a, lastWake: this.autoWake.lastWake(a.name) }));
      const al = this.cfg.alerts || {};
      const emergency = al.emergencyFile ? this.probes.readJson(al.emergencyFile) : null;
      const killExists = al.killFile ? this.probes.statFile(al.killFile).exists : false;
      const diskFreeBytes = al.diskPath ? this.probes.diskFree(al.diskPath) : null;
      const crashLoops = agents.filter((a) => a.state === 'crash-loop').map((a) => { const s = (this.opts.ptys ? this.opts.ptys.snapshot() : {})[a.name] || {}; return { name: a.name, count: (s.crashLoop || {}).count || 0, backoffMin: (s.crashLoop || {}).backoffMin || 0 }; });
      const alerts = G.buildAlerts({ emergency, killExists, cpu: this.cpu.current(), cpuAlarm: this.cpu.alarm(now), diskFreeBytes, diskMinBytes: (Number(al.diskMinGb) || 5) * 1024 ** 3, crashLoops, components });
      this.snapshot = {
        at: new Date(now).toISOString(), overall: G.worst(components.map((c) => c.status).concat(agents.map((a) => a.status))), components, agents, alerts,
        cpu: this.cpu.current(), diskFreeGb: Number.isFinite(diskFreeBytes) ? Math.round(diskFreeBytes / 1024 ** 3 * 10) / 10 : null, emergency: !!(emergency && emergency.active), kill: killExists,
        wakes: this.wakes.slice(-20), wakeMessage: this.cfg.agents.wakeMessage, asleepMin: Number(this.cfg.agents.asleepMin) || 20, testMode: this.testMode,
      };
      this.writeOutput();
      this.emit('status', this.snapshot);
    } finally { this.busy = false; }
    return this.snapshot;
  }

  writeOutput() {
    if (!this.outputFile) return;
    try { fs.mkdirSync(path.dirname(this.outputFile), { recursive: true }); const tmp = `${this.outputFile}.tmp`; fs.writeFileSync(tmp, JSON.stringify(this.snapshot, null, 2)); fs.renameSync(tmp, this.outputFile); } catch (e) { log.error('guardian output', e); }
  }

  /** Manual Wake button and auto-wake share this: types the nudge line into a running agent's terminal. */
  wake(name, { reason = 'manual', message, now = Date.now() } = {}) {
    const text = String(message || this.cfg.agents.wakeMessage || '').trim();
    if (!text) return { ok: false, error: 'no wake message configured' };
    if (!this.opts.ptys || !this.opts.ptys.isRunning(name)) return { ok: false, error: `${name} is not running` };
    const ok = this.opts.ptys.send(name, text);
    const entry = { at: new Date(now).toISOString(), name, reason, ok: !!ok };
    this.wakes.push(entry); if (this.wakes.length > 100) this.wakes.shift();
    this.autoWake.record(name, now);
    log.info(`guardian wake ${name} (${reason}): ${ok ? 'sent' : 'failed'}`);
    return ok ? { ok: true } : { ok: false, error: 'write failed' };
  }
  autoWakeTick(agents, now) {
    for (const a of agents) {
      if (!a.autoWake || a.state !== 'asleep' || !a.canWake) continue;
      if (!this.autoWake.tryWake(a.name, now)) continue;
      const r = this.wake(a.name, { reason: 'auto', now });
      if (r.ok) this.emit('woke', a.name);
    }
  }
}

module.exports = { Guardian, loadGuardianConfig, schedFilter, statFile, tailText };
