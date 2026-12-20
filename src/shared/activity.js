'use strict';
// Pipeline (non-terminal) agents: grouping, provider badge, status mapping and
// log filtering. Pure functions; file access lives in src/main/activity.js.

// Default department -> sidebar group mapping. Installs override or extend it with the
// `departments` config key: { "groups": { "SALES": "Sales", ... }, "fallback": "Other" }.
const GROUPS = ['Lead', 'Product', 'Media', 'Engineering', 'Ops/Research'];
const DEPT_GROUP = {
  LEAD: 'Lead', PRODUCT: 'Product', SOCIAL: 'Media', CREATIVE: 'Media',
  ENGINEERING: 'Engineering', QUALITY: 'Engineering',
  RESEARCH: 'Ops/Research', OPERATIONS: 'Ops/Research', MANAGEMENT: 'Ops/Research',
};
const FALLBACK_GROUP = 'Ops/Research';
const ACTIVE_WINDOW_MS = 5 * 60 * 1000;

/** Merge the optional `departments` config ({ groups, fallback }) over the defaults. */
function departmentMap(departments) {
  const d = departments && typeof departments === 'object' ? departments : {};
  const groups = { ...DEPT_GROUP };
  for (const [k, v] of Object.entries(d.groups || {})) if (v) groups[String(k).toUpperCase()] = String(v);
  return { groups, fallback: d.fallback ? String(d.fallback) : FALLBACK_GROUP };
}

function groupFor(department, map = departmentMap()) {
  return map.groups[String(department || '').toUpperCase()] || map.fallback;
}

// Agents that use Codex for non-obvious reasons (roster adapter is "manual").
const PROVIDER_OVERRIDE = { luna: 'Codex·Luna' };

/** Provider badge: Claude / Codex / Codex·Luna / Gemini / Code. */
function providerFor(entry) {
  if (!entry) return 'Claude';
  const o = PROVIDER_OVERRIDE[String(entry.name || '').toLowerCase()];
  if (o) return o;
  const ad = String(entry.adapter || '').toLowerCase();
  const model = String(entry.model || '').toLowerCase();
  if (ad.startsWith('codex') || model.startsWith('codex')) return 'Codex';
  if (ad.startsWith('gemini') || model.startsWith('gemini')) return 'Gemini';
  if (ad.startsWith('claude') || ad === 'main-pc' || model.startsWith('claude')) return 'Claude';
  return 'Code';
}

function isRetired(e) {
  if (!e) return false;
  return e.retired === true || /^retired$/i.test(String(e.status || e.state || ''));
}

function modelLabel(e) {
  const m = e && e.model;
  return m ? String(m).replace(/^claude-/, '') : 'code';
}

/** Roster entry -> console agent descriptor (kind: 'pipeline'). */
function pipelineAgent(e, deptMap) {
  return {
    kind: 'pipeline', name: String(e.name), crewId: e.id || null, department: e.department || '',
    group: groupFor(e.department, deptMap), provider: providerFor(e), model: modelLabel(e),
    adapter: e.adapter || null, title: e.title || '', runs: e.runs || '',
  };
}

/** Pipeline agents = roster minus retired minus names that already have a Claude terminal. */
function buildPipeline(roster, terminalNames, deptMap) {
  const have = new Set(terminalNames.map((n) => n.toLowerCase()));
  const seen = new Set();
  const out = [];
  for (const e of roster || []) {
    if (!e || !e.name || isRetired(e)) continue;
    const k = String(e.name).toLowerCase();
    if (have.has(k) || seen.has(k)) continue;
    seen.add(k);
    out.push(pipelineAgent(e, deptMap));
  }
  return out;
}

/** Roster entry for a terminal agent, matched by name only (or explicit crewId). */
function findRosterEntry(agent, roster) {
  const l = agent.name.toLowerCase();
  return (roster || []).find((e) => e && (String(e.name || '').toLowerCase() === l || (agent.crewId && e.id === agent.crewId))) || null;
}

const toMs = (s) => { const t = Date.parse(s || ''); return Number.isFinite(t) ? t : null; };

/**
 * Status dot for a pipeline agent: 'running' | 'blocked' | 'idle'.
 * tasks: crew tasks of this agent; hubEntries: hub agents.json rows for it
 * (newest first); statusEntry: its hub status.json record.
 */
function pipelineStatus({ tasks = [], hubEntries = [], statusEntry = null, now = Date.now() } = {}) {
  if (tasks.some((t) => t.state === 'RUNNING')) return 'running';
  for (const e of hubEntries) {
    if (e.state && e.state !== 'done' && e.state !== 'blocked' && e.state !== 'failed') {
      const t = toMs(e.at || e.started); if (t !== null && now - t <= ACTIVE_WINDOW_MS) return 'running';
    }
  }
  if (statusEntry) {
    const t = toMs(statusEntry.updated_at);
    if (t !== null && now - t <= ACTIVE_WINDOW_MS && /work|run|active/i.test(String(statusEntry.status || ''))) return 'running';
  }
  if (tasks.some((t) => t.state === 'BLOCKED' || t.state === 'FAILED')) return 'blocked';
  const latest = hubEntries[0];
  if (latest && (latest.state === 'blocked' || latest.state === 'failed')) return 'blocked';
  if (statusEntry && /block|fail|error/i.test(String(statusEntry.status || ''))) return 'blocked';
  return 'idle';
}

/** hub agents.json rows for a name, newest first. */
function hubEntriesFor(name, hubList, limit = 5) {
  if (!Array.isArray(hubList)) return [];
  const l = name.toLowerCase();
  return hubList.filter((e) => e && String(e.name || '').toLowerCase() === l)
    .sort((a, b) => String(b.at || '').localeCompare(String(a.at || ''))).slice(0, limit);
}

function statusEntryFor(agent, statusJson) {
  if (!statusJson || typeof statusJson !== 'object') return null;
  const keys = [agent.crewId, agent.name.toLowerCase()].filter(Boolean);
  for (const k of keys) if (statusJson[k] && typeof statusJson[k] === 'object') return statusJson[k];
  return null;
}

/** Most relevant task: RUNNING, VERIFYING, BLOCKED, READY, QUEUED. */
function currentTask(tasks) {
  const rank = { RUNNING: 0, VERIFYING: 1, BLOCKED: 2, READY: 3, QUEUED: 4 };
  const r = (t) => (rank[t.state] === undefined ? 9 : rank[t.state]);
  return [...tasks].filter((t) => r(t) < 9).sort((a, b) => (r(a) - r(b)) || b.id.localeCompare(a.id))[0] || null;
}

/** Build { agentName: { pstatus, task, taskCount, activity } } for pipeline agents. */
function mapPipeline(agents, tasks, hubList, statusJson, now = Date.now()) {
  const out = {};
  for (const a of agents) {
    const mine = tasks.filter((t) => t.assigned_agent && t.assigned_agent === a.crewId);
    const hub = hubEntriesFor(a.name, hubList);
    const st = statusEntryFor(a, statusJson);
    const act = hub[0] || null;
    out[a.name] = {
      pstatus: pipelineStatus({ tasks: mine, hubEntries: hub, statusEntry: st, now }),
      task: currentTask(mine),
      taskCount: mine.length,
      activity: act ? { activity: act.activity || '', state: act.state || '', role: act.role || '' }
        : st && st.activity ? { activity: st.activity, state: st.status || '', role: '' } : null,
    };
  }
  return out;
}

// Keywords used to filter the shared loop log (paths.loopLog) per agent come from the
// `loopKeywords` config key: { "agentname": ["Keyword", ...] } (names matched case-insensitively).
function loopKeywords(agent, map) {
  if (!map || typeof map !== 'object') return null;
  const l = agent.name.toLowerCase();
  const k = Object.keys(map).find((n) => n.toLowerCase() === l);
  const v = k ? map[k] : null;
  return Array.isArray(v) && v.length ? v.map(String) : null;
}

/** Last `max` lines of `text` containing any keyword (whole-word, case-insensitive). */
function filterLines(text, keywords, max = 60) {
  if (!keywords || !keywords.length) return [];
  const res = keywords.map((k) => new RegExp('(^|[^A-Za-z])' + String(k).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '([^A-Za-z]|$)', 'i'));
  const lines = String(text || '').split(/\r?\n/).filter((l) => l && res.some((r) => r.test(l)));
  return lines.slice(-max);
}

module.exports = {
  GROUPS, ACTIVE_WINDOW_MS, departmentMap, groupFor, providerFor, isRetired, modelLabel, pipelineAgent, buildPipeline,
  findRosterEntry, pipelineStatus, hubEntriesFor, statusEntryFor, currentTask, mapPipeline,
  loopKeywords, filterLines,
};
