'use strict';
// Full crew task documents (requested_by, assigned_agent, state, updated_at...) in one node spawn:
// the hub's crew store module (MariaDB) is imported by file URL and `listTasks({ all: true })` is
// printed as JSON. Falls back to the `crew.mjs list` text (no timestamps) when no store is configured.
// Read-only: nothing here changes a task.

const fs = require('fs');
const { execFile } = require('child_process');
const { pathToFileURL } = require('url');
const { parseCrewList } = require('../shared/tasks');

const SCRIPT = (url) => `const c = await import(${JSON.stringify(url)}); const t = await c.listTasks({ all: true, limit: 500 }); process.stdout.write(JSON.stringify(t)); process.exit(0);`;

class CrewDocs {
  constructor({ storeModule = '', crewTool = '', ttlMs = 30000, exec = execFile } = {}) {
    this.storeModule = storeModule; this.crewTool = crewTool; this.ttlMs = ttlMs; this.exec = exec;
    this.cache = { at: 0, docs: null, full: false, error: null };
    this.inflight = null;
  }
  get available() { return !!((this.storeModule && fs.existsSync(this.storeModule)) || (this.crewTool && fs.existsSync(this.crewTool))); }
  /** Cached for ttlMs; concurrent callers share one spawn. Returns { docs, full, error }. */
  tasks(now = Date.now()) {
    if (this.cache.docs && now - this.cache.at < this.ttlMs) return Promise.resolve(this.cache);
    if (this.inflight) return this.inflight;
    this.inflight = this.fetch().then((r) => { this.cache = { ...r, at: now }; this.inflight = null; return this.cache; });
    return this.inflight;
  }
  run(args) {
    return new Promise((resolve) => {
      this.exec('node', args, { timeout: 25000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => resolve({ err, stdout: String(stdout || ''), stderr: String(stderr || '') }));
    });
  }
  async fetch() {
    if (this.storeModule && fs.existsSync(this.storeModule)) {
      const r = await this.run(['--input-type=module', '-e', SCRIPT(pathToFileURL(this.storeModule).href)]);
      if (!r.err) {
        try { const docs = JSON.parse(r.stdout); if (Array.isArray(docs)) return { docs, full: true, error: null }; } catch { /* fall through */ }
      }
      const fallback = await this.fromList();
      return { ...fallback, error: `crew store: ${(r.err && r.err.message) || r.stderr.split('\n')[0] || 'unparsable output'}` };
    }
    return this.fromList();
  }
  async fromList() {
    if (!this.crewTool || !fs.existsSync(this.crewTool)) return { docs: null, full: false, error: 'no crew tool configured' };
    const r = await this.run([this.crewTool, 'list']);
    if (r.err) return { docs: null, full: false, error: `crew list: ${r.err.message}` };
    return { docs: parseCrewList(r.stdout), full: false, error: null };
  }
}

module.exports = { CrewDocs };
