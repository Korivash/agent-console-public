'use strict';
// One PTY per agent. Output goes to the renderer only; nothing is logged.

const { EventEmitter } = require('events');
const { execFile } = require('child_process');
const fs = require('fs');
const { StatusTracker } = require('../shared/status');
const { launchArgs, needsFreshStart } = require('../shared/config');
const { resolveExe } = require('../shared/exe');
const { CrashLoop } = require('../shared/guardian');
const log = require('./log');

let pty = null;
function loadPty() {
  if (!pty) pty = require('@homebridge/node-pty-prebuilt-multiarch');
  return pty;
}

/** How a relayed line is typed into an agent's TUI. Claude Code: plain text, Enter 250 ms later. Codex (owner 2026-10-05: relay
 *  messages sat in Luna's box until someone pressed Enter): its TUI treats fast keystrokes as a paste burst and turns the Enter
 *  into a newline, so the text goes in as an explicit bracketed paste and Enter follows after the burst window. */
function sendPlan(agent, text, enterDelayMs) {
  const codex = /codex/i.test(String((agent && (agent.provider || agent.exe)) || ''));
  return codex
    ? { text: `\x1b[200~${String(text)}\x1b[201~`, enterDelayMs: enterDelayMs ?? 800 }
    : { text: String(text), enterDelayMs: enterDelayMs ?? 250 };
}

class PtyManager extends EventEmitter {
  constructor() {
    super();
    this.sessions = new Map(); // name -> { proc, tracker, agent, status, cols, rows, stopping }
    this.crashes = new CrashLoop(); // unrequested non-zero exits per agent; backoff for automatic starts
    this.timer = setInterval(() => this.tick(), 1000);
    if (this.timer.unref) this.timer.unref();
  }

  get(name) { return this.sessions.get(name); }

  isRunning(name) {
    const s = this.sessions.get(name);
    return !!(s && s.proc);
  }

  /** Spawn claude.exe (or any command) for an agent. */
  start(agent, opts = {}) {
    const existing = this.sessions.get(agent.name);
    if (existing && existing.proc) return { ok: false, error: 'already running' };
    const cols = Math.max(20, opts.cols || (existing && existing.cols) || 120);
    const rows = Math.max(5, opts.rows || (existing && existing.rows) || 30);
    const args = opts.args || launchArgs(agent, opts);
    // Drop a parent Claude session's vars (CLAUDECODE, CLAUDE_CODE_*, CLAUDE_PID, NO_COLOR):
    // with them claude.exe thinks it is nested and exits right away.
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDECODE$|CLAUDE_CODE_|CLAUDE_PID$|NO_COLOR$)/i.test(k)));
    Object.assign(env, { TERM: 'xterm-256color', COLORTERM: 'truecolor' });
    let cwdOk = false; try { cwdOk = fs.statSync(agent.cwd).isDirectory(); } catch { /* missing */ }
    if (!cwdOk) return { ok: false, error: `folder missing: ${agent.cwd}` };
    // ConPTY does not search PATHEXT: a bare "codex" (npm shim codex.cmd) would exit with code 2 at once.
    const wanted = opts.exe || agent.exe;
    const resolved = resolveExe(wanted, env);
    if (!resolved.found && !/[\\/]/.test(String(wanted))) return { ok: false, error: `"${wanted}" was not found on PATH. Install the CLI or set "exe" for ${agent.name} in config.json.` };
    const file = resolved.file;
    let proc;
    try {
      proc = loadPty().spawn(file, args, { name: 'xterm-256color', cols, rows, cwd: agent.cwd, env, useConpty: true });
    } catch (e) {
      log.error(`spawn failed for ${agent.name}: ${file} ${JSON.stringify(args)} cwd=${agent.cwd}`, e);
      return { ok: false, error: `spawn failed: ${e.message}` };
    }
    const tracker = new StatusTracker();
    tracker.start();
    const s = { proc, tracker, agent, status: 'stopped', cols, rows, stopping: false, pid: proc.pid, tail: '', startedAt: new Date().toISOString(), exitCode: null, exitedAt: null, lastOutputAt: new Date().toISOString() };
    this.sessions.set(agent.name, s);
    proc.onData((data) => {
      tracker.output(data);
      s.tail = (s.tail + data).slice(-4000);
      s.lastOutputAt = new Date().toISOString();
      this.emit('data', agent.name, data);
      this.setStatus(agent.name, 'working');
    });
    log.info(`started ${agent.name} pid=${proc.pid} ${file} ${JSON.stringify(args)}`);
    proc.onExit(({ exitCode }) => {
      log.info(`exited ${agent.name} code=${exitCode}`);
      if (s.killTimer) clearTimeout(s.killTimer);
      s.proc = null; s.exitCode = exitCode; s.exitedAt = new Date().toISOString();
      tracker.stop();
      this.crashes.exit(agent.name, { requested: !!s.stopping, exitCode });
      this.setStatus(agent.name, 'stopped', exitCode);
      this.emit('exit', agent.name, exitCode);
      if (!s.stopping && needsFreshStart(opts, exitCode, s.tail)) {
        log.info(`${agent.name}: nothing to resume, starting a fresh session`);
        this.emit('data', agent.name, '\r\n\x1b[33m[console] No earlier conversation in this folder - starting a fresh session.\x1b[0m\r\n');
        setImmediate(() => this.start(agent, { ...opts, continue: false, args: undefined }));
      }
    });
    this.setStatus(agent.name, 'working');
    return { ok: true, pid: proc.pid };
  }

  write(name, data) {
    const s = this.sessions.get(name);
    if (!s || !s.proc) return false;
    s.tracker.input();
    s.proc.write(data);
    return true;
  }

  /** Type a line and press Enter. The Enter goes in a separate write after a short pause: written in the same
   *  chunk, TUIs like Claude Code treat text+CR as one paste and never submit it (relay messages sat unsent). */
  send(name, text, enterDelayMs) {
    const plan = sendPlan(this.sessions.get(name)?.agent, text, enterDelayMs);
    if (!this.write(name, plan.text)) return false;
    setTimeout(() => this.write(name, '\r'), plan.enterDelayMs);
    return true;
  }

  resize(name, cols, rows) {
    const s = this.sessions.get(name);
    if (!s) return false;
    s.cols = cols; s.rows = rows;
    if (s.proc) { try { s.proc.resize(Math.max(2, cols), Math.max(1, rows)); } catch { /* ignore */ } }
    return true;
  }

  /** Graceful stop: Ctrl+C twice (Claude Code exits on a double Ctrl+C), then kill. */
  stop(name, { graceMs = 4000 } = {}) {
    const s = this.sessions.get(name);
    if (!s || !s.proc) return Promise.resolve(false);
    if (s.stopping) return s.stopping;
    s.stopping = new Promise((resolve) => {
      const onExit = (n) => { if (n !== name) return; this.off('exit', onExit); s.stopping = null; resolve(true); };
      this.on('exit', onExit);
      try { s.proc.write('\x03'); } catch { /* ignore */ }
      setTimeout(() => { try { if (s.proc) s.proc.write('\x03'); } catch { /* ignore */ } }, 400);
      s.killTimer = setTimeout(() => { if (s.proc) this.kill(name); }, graceMs);
    });
    return s.stopping;
  }

  kill(name) {
    const s = this.sessions.get(name);
    if (!s || !s.proc) return false;
    const pid = s.pid;
    try { s.proc.kill(); } catch { /* ignore */ }
    // Belt and braces: ConPTY children sometimes outlive the pty handle.
    if (pid) execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {});
    return true;
  }

  async restart(agent, opts = {}) {
    await this.stop(agent.name);
    return this.start(agent, opts);
  }

  async stopAll() {
    await Promise.all([...this.sessions.keys()].map((n) => this.stop(n)));
  }

  setStatus(name, status, exitCode) {
    const s = this.sessions.get(name);
    if (!s) return;
    if (s.status === status) return;
    s.status = status;
    // `stopping` tells the UI an exit was requested (Stop/Restart), so a non-zero code is not a crash.
    this.emit('status', name, status, { pid: s.pid, exitCode, requested: !!s.stopping, startedAt: s.startedAt, exitedAt: s.exitedAt });
  }

  tick() {
    const now = Date.now();
    for (const [name, s] of this.sessions) {
      if (!s.proc) continue;
      this.setStatus(name, s.tracker.status(now));
    }
  }

  /** Crash-loop state for an agent ({ count, inLoop, backoffUntil, backoffMin }). */
  crashInfo(name) { return this.crashes.info(name); }
  /** True while automatic starts (boot, auto-wake) must wait; manual buttons never check this. */
  crashBlocked(name) { return this.crashes.blocked(name); }

  snapshot() {
    const out = {};
    for (const [name, s] of this.sessions) {
      const crash = this.crashes.info(name);
      out[name] = { status: s.proc ? s.status : 'stopped', pid: s.pid, startedAt: s.startedAt, exitCode: s.proc ? null : s.exitCode, exitedAt: s.proc ? null : s.exitedAt, lastOutputAt: s.lastOutputAt || null, crashLoop: crash.count ? crash : null };
    }
    return out;
  }

  dispose() {
    clearInterval(this.timer);
    for (const name of this.sessions.keys()) this.kill(name);
  }
}

module.exports = { PtyManager, loadPty, sendPlan };
