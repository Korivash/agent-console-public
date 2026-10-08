'use strict';
// Read-only hub integration: crew tasks and hub activity, refreshed on a timer.

const fs = require('fs');
const { execFile } = require('child_process');
const { mapTasks, parseCrewList } = require('../shared/tasks');
const { mapPipeline } = require('../shared/activity');

function readJson(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; }
}

function crewList(tool) {
  return new Promise((resolve) => {
    if (!tool || !fs.existsSync(tool)) return resolve('');
    execFile('node', [tool, 'list'], { timeout: 20000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      resolve(err ? '' : String(stdout));
    });
  });
}

class HubPoller {
  constructor(cfg, onUpdate) {
    this.cfg = cfg;
    this.onUpdate = onUpdate;
    this.timer = null;
    this.last = {};
    this.lastCrewAgents = null;
    this.rawTasks = [];
    this.hubList = null;
    this.statusJson = null;
  }
  start() {
    this.refresh();
    this.timer = setInterval(() => this.refresh(), this.cfg.hub.refreshMs || 30000);
  }
  stop() { if (this.timer) clearInterval(this.timer); }
  async refresh() {
    try {
      const text = await crewList(this.cfg.hub.crewTool);
      const crewAgents = readJson(this.cfg.hub.crewAgents) || this.lastCrewAgents;
      this.lastCrewAgents = crewAgents;
      const hub = readJson(this.cfg.hub.hubAgents);
      this.rawTasks = parseCrewList(text);
      this.hubList = hub;
      this.statusJson = readJson(this.cfg.hub.hubStatus);
      this.last = {
        ...mapPipeline(this.cfg.pipeline || [], this.rawTasks, hub, this.statusJson),
        ...mapTasks(this.cfg.agents, text, crewAgents, hub),
      };
      this.onUpdate(this.last);
    } catch { /* hub is optional */ }
  }
}

module.exports = { HubPoller, crewList };
