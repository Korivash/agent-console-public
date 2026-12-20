'use strict';
const fs = require('fs');
const path = require('path');
const { departmentMap, groupFor, buildPipeline, findRosterEntry } = require('./activity');

// Portable defaults contain no machine-specific paths. Integrations are opt-in.
const DEFAULTS = {
  agentsRoot: '', openAgentScript: '', claudeExe: 'claude', permissionMode: '', startupPrompt: '',
  hub: { crewTool: '', crewAgents: '', hubAgents: '', hubStatus: '', refreshMs: 30000 },
  paths: Object.fromEntries(['runsRoot','loopLog','geminiBudget','codexBudget','researchRoot','researchFeed','turnsDir','proposals','proposalDecisions','teamLog','fifteenMin','onyxSignal','hubDigest','mediaLogs'].map((k) => [k, ''])),
  plugins: { crewBoard: false, hubActivity: false, pipelineBrain: false, controlEndpoint: false, guardian: false },
  control: { filePath: '' }, guardianConfig: '', agents: [],
  // Optional: department -> group map ({ groups, fallback }), per-agent loop-log keywords and research folders.
  departments: null, loopKeywords: {}, researchDirs: {},
};
function parseModelTable(psText) {
  const m = /\$Models\s*=\s*@\{([\s\S]*?)\}/.exec(psText || ''); if (!m) return [];
  const out = []; const re = /['"]([^'"]+)['"]\s*=\s*['"]([^'"]+)['"]/g; let x;
  while ((x = re.exec(m[1]))) out.push({ name: x[1], model: x[2] }); return out;
}
function normalizeAgent(a, cfg) {
  if (!a || !a.name) return null;
  const provider = String(a.provider || 'Claude Code');
  const fallback = { 'Claude Code': cfg.claudeExe || 'claude', 'Codex': 'codex', 'Gemini': 'gemini' }[provider] || 'claude';
  const exe = a.exe || fallback;
  const model = a.model || '';
  const args = Array.isArray(a.args) ? a.args.slice() : (model ? ['--model', model] : []);
  const permissionMode = a.permissionMode === undefined ? cfg.permissionMode : a.permissionMode;
  if (provider === 'Claude Code' && !Array.isArray(a.args) && permissionMode) args.push('--permission-mode', String(permissionMode));
  return { name: String(a.name), model, cwd: a.cwd || (cfg.agentsRoot ? path.join(cfg.agentsRoot, a.name) : ''), exe,
    args, crewId: a.crewId || null, color: a.color || null, groupOverride: a.group || null,
    startupPrompt: a.startupPrompt === undefined ? (cfg.startupPrompt || null) : (a.startupPrompt || null), kind: 'terminal', provider, title: '' };
}
function buildConfig(json, psText, roster) {
  const j = json || {};
  const cfg = { ...DEFAULTS, ...j, hub: { ...DEFAULTS.hub, ...(j.hub || {}) }, paths: { ...DEFAULTS.paths, ...(j.paths || {}) }, plugins: { ...DEFAULTS.plugins, ...(j.plugins || {}) }, control: { ...DEFAULTS.control, ...(j.control || {}) } };
  // Guardian: on by default for installs that already use the hub plugins (the owner's live config predates the key).
  if (!j.plugins || j.plugins.guardian === undefined) cfg.plugins.guardian = !!(cfg.plugins.crewBoard || cfg.plugins.pipelineBrain);
  let list = Array.isArray(cfg.agents) ? cfg.agents : [];
  if (!list.length && psText) list = parseModelTable(psText);
  list = list.concat(Array.isArray(j.extraAgents) ? j.extraAgents : []);
  const seen = new Set();
  cfg.agents = list.map((a) => normalizeAgent(a, cfg)).filter((a) => a && !seen.has(a.name.toLowerCase()) && seen.add(a.name.toLowerCase()));
  const rosterList = Array.isArray(roster) ? roster : (roster && roster.agents) || [];
  // Group: explicit config group, else the roster department's group (unmatched agents fall into the roster's
  // catch-all group), else none when there is no roster at all (generic installs show one plain "Agents" list).
  const deptMap = departmentMap(cfg.departments);
  for (const a of cfg.agents) { const r = findRosterEntry(a, rosterList); a.department = r && r.department || ''; a.group = a.groupOverride || (rosterList.length ? groupFor(a.department, deptMap) : ''); a.title = r && r.title || ''; }
  cfg.pipeline = cfg.plugins.pipelineBrain ? buildPipeline(rosterList, cfg.agents.map((a) => a.name), deptMap) : [];
  return cfg;
}
function loadConfig(configPath) {
  let json = {};
  try { json = JSON.parse(fs.readFileSync(configPath, 'utf8')); } catch {}
  const plugins = { ...DEFAULTS.plugins, ...(json.plugins || {}) };
  let roster = [];
  if (plugins.crewBoard || plugins.hubActivity || plugins.pipelineBrain) {
    try { roster = JSON.parse(fs.readFileSync(json.hub && json.hub.crewAgents || '', 'utf8')); } catch {}
  }
  let script = ''; try { if (json.openAgentScript) script = fs.readFileSync(json.openAgentScript, 'utf8'); } catch {}
  return buildConfig(json, script, roster);
}
/** Seed a missing per-user config from the owner profile only when old machine state proves this is an upgrade. */
function migrateOwnerConfig({ configPath, profilePath, agentsRoot, settingsPath }) {
  if (fs.existsSync(configPath)) {
    // New owner-profile agents are appended to an existing live config by name, preserving local edits.
    let changed = false;
    try {
      const live = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      const profile = JSON.parse(fs.readFileSync(profilePath, 'utf8'));
      const sameOwnerProfile = live.agentsRoot && profile.agentsRoot && path.resolve(live.agentsRoot) === path.resolve(profile.agentsRoot);
      if (!sameOwnerProfile) return false;
      const existing = Array.isArray(live.agents) ? live.agents : [];
      const extra = Array.isArray(live.extraAgents) ? live.extraAgents : [];
      const names = new Set(existing.concat(extra).map((a) => String(a && a.name || '').toLowerCase()));
      const additions = [...(profile.agents || []), ...(profile.extraAgents || [])].filter((a) => a && a.name && !names.has(String(a.name).toLowerCase()));
      if (additions.length) {
        live.extraAgents = extra.concat(additions);
        fs.writeFileSync(configPath, JSON.stringify(live, null, 2));
        changed = true;
      }
    } catch { /* malformed or unavailable config/profile is left untouched */ }
    return changed;
  }
  let priorSettings = false;
  try {
    const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    priorSettings = Array.isArray(settings.autoStart) && settings.split && typeof settings.split === 'object' &&
      !Array.isArray(settings.split) && Number.isFinite(settings.split.mode) && Array.isArray(settings.split.agents);
  } catch {}
  let priorFolders = false, ownerProfile = false;
  try { priorFolders = fs.statSync(agentsRoot).isDirectory(); } catch {}
  try { ownerProfile = fs.statSync(profilePath).isFile(); } catch {}
  if (!priorSettings || !priorFolders || !ownerProfile) return false;
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.copyFileSync(profilePath, configPath);
  return true;
}
// --continue is a Claude Code flag; Codex/Gemini agents always start fresh.
function launchArgs(agent, opts = {}) { const args = agent.args.slice(); if (opts.continue && (agent.provider || 'Claude Code') === 'Claude Code' && !args.includes('--continue')) args.push('--continue'); if (agent.startupPrompt && opts.shift !== false) args.push(agent.startupPrompt); return args; }
function needsFreshStart(opts, exitCode, output) { return !!(opts && opts.continue) && exitCode !== 0 && /No conversation found to continue/i.test(String(output || '')); }
module.exports = { DEFAULTS, parseModelTable, buildConfig, loadConfig, migrateOwnerConfig, launchArgs, normalizeAgent, needsFreshStart };
