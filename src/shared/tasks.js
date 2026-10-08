'use strict';
// Crew task mapping: parse `node crew.mjs list` and the hub agents.json file, and
// decide which task line to show under each console agent.

// `${id}  ${state.padEnd(9)} P${priority} ${assigned.padEnd(14)} ${project.padEnd(8)} ${title}`
const LINE_RE = /^(T-\S+)\s+([A-Z_]+)\s+P(\d)\s+(\S+)\s+(\S+)\s+(.*)$/;

const STATE_RANK = { RUNNING: 0, VERIFYING: 1, READY: 2, QUEUED: 3, BLOCKED: 4, PAUSED: 5 };
const SHOWN_STATES = ['RUNNING', 'READY'];

function parseCrewList(text) {
  const out = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const m = LINE_RE.exec(raw.trim());
    if (!m) continue;
    out.push({
      id: m[1],
      state: m[2],
      priority: Number(m[3]),
      assigned_agent: m[4] === '-' ? null : m[4],
      project: m[5],
      title: m[6].trim(),
    });
  }
  return out;
}

/** crew/agents.json -> { id: name } */
function crewIdToName(crewAgentsJson) {
  const map = {};
  const list = (crewAgentsJson && crewAgentsJson.agents) || [];
  for (const a of list) if (a && a.id && a.name) map[a.id] = a.name;
  return map;
}

/**
 * Which crew ids belong to a console agent? Match by explicit crewId, by crew
 * name (case-insensitive), or by the id equal to the lowercased agent name
 * (so the "Builder" folder picks up the "builder" crew id).
 */
function crewIdsForAgent(agent, idToName) {
  const ids = new Set();
  const lname = agent.name.toLowerCase();
  if (agent.crewId) ids.add(agent.crewId);
  for (const [id, name] of Object.entries(idToName)) {
    if (String(name).toLowerCase() === lname) ids.add(id);
    if (id.toLowerCase() === lname) ids.add(id);
  }
  if (idToName[lname] === undefined && ids.size === 0) ids.add(lname);
  return [...ids];
}

/** Pick the most relevant task for an agent: RUNNING before READY, then lower P first. */
function pickTask(tasks, crewIds, states = SHOWN_STATES) {
  const mine = tasks.filter((t) => t.assigned_agent && crewIds.includes(t.assigned_agent) && states.includes(t.state));
  mine.sort((a, b) => (STATE_RANK[a.state] - STATE_RANK[b.state]) || (a.priority - b.priority) || a.id.localeCompare(b.id));
  return mine[0] || null;
}

const ACTIVITY_MAX_AGE_MS = 12 * 60 * 60 * 1000;

/** Hub activity (hub agents.json): latest non-done entry for a name, at most 12h old. */
function hubActivityFor(agentName, hubList, now = Date.now()) {
  if (!Array.isArray(hubList)) return null;
  const lname = agentName.toLowerCase();
  const fresh = (e) => { const t = Date.parse(e.at || e.started || ''); return Number.isFinite(t) && now - t <= ACTIVITY_MAX_AGE_MS; };
  const mine = hubList
    .filter((e) => e && String(e.name || '').toLowerCase() === lname && e.state && e.state !== 'done' && fresh(e))
    .sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
  return mine[0] ? { activity: mine[0].activity || '', state: mine[0].state, role: mine[0].role || '' } : null;
}

/** Build { agentName: { task, activity } } for every console agent. */
function mapTasks(agents, crewListText, crewAgentsJson, hubList, now = Date.now()) {
  const tasks = parseCrewList(crewListText);
  const idToName = crewIdToName(crewAgentsJson);
  const out = {};
  for (const a of agents) {
    const ids = crewIdsForAgent(a, idToName);
    out[a.name] = { task: pickTask(tasks, ids), activity: hubActivityFor(a.name, hubList, now), crewIds: ids };
  }
  return out;
}

module.exports = { parseCrewList, crewIdToName, crewIdsForAgent, pickTask, hubActivityFor, mapTasks, SHOWN_STATES };
