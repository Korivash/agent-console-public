'use strict';
// Boss routing view: what the owner asked for and where the lead sent it. Pure mapping over
// crew task documents (requested_by, assigned_agent, state, updated_at), an optional
// owner-instructions.json (standing rules for an automated job) and lines forwarded from the console. No system calls.

const MIN = 60 * 1000;
const OPEN_STATES = new Set(['QUEUED', 'READY', 'RUNNING', 'VERIFYING', 'BLOCKED', 'PAUSED', 'WAITING', 'STALE']);

function ageMinOf(iso, now) { const t = Date.parse(iso || ''); return Number.isFinite(t) ? Math.max(0, Math.round((now - t) / MIN)) : null; }
function firstLine(s) { return String(s || '').split(/\r?\n/)[0].trim(); }

/** owner-instructions.json: an array of { ticker, side, rule, threshold, note, set_at }; anything else -> []. */
function parseOwnerInstructions(text) {
  try { const v = JSON.parse(String(text || '')); return Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []; } catch { return []; }
}

/**
 * tasks: full crew docs (preferred) or `crew.mjs list` rows (no requested_by/updated_at). With full docs only owner
 * requests are listed; with list rows every open task is listed and flagged `source: 'unknown'`.
 */
function buildRoutingRows({ tasks = [], instructions = [], forwards = [], idToName = {}, instructionsTarget = 'instructions', now = Date.now(), limit = 80, includeClosedHours = 48 } = {}) {
  const rows = [];
  const full = tasks.some((t) => t && t.requested_by !== undefined);
  for (const t of tasks) {
    if (!t || !t.id) continue;
    const owner = full ? String(t.requested_by || '').toLowerCase() === 'owner' : true;
    if (!owner) continue;
    const upd = ageMinOf(t.updated_at, now); const created = ageMinOf(t.created_at, now);
    if (!OPEN_STATES.has(t.state) && (upd == null || upd > includeClosedHours * 60) && full) continue;
    const agentId = t.assigned_agent || null;
    rows.push({
      kind: 'task', id: t.id, title: firstLine(t.title), state: t.state || '?', agentId, to: agentId ? (idToName[agentId] || agentId) : '(unassigned)',
      source: full ? (t.requested_by || 'unknown') : 'unknown', routing: t.routing_reason || '', ageMin: upd, createdMin: created, open: OPEN_STATES.has(t.state),
      sortAt: Date.parse(t.updated_at || t.created_at || '') || 0,
    });
  }
  for (const i of instructions) {
    const age = ageMinOf(i.set_at, now);
    rows.push({ kind: 'instruction', id: String(i.ticker || 'instruction'), title: `${i.rule || ''}${i.threshold != null ? ` @ ${i.threshold}` : ''}${i.note ? ` - ${i.note}` : ''}`.trim(), state: 'ACTIVE', agentId: instructionsTarget, to: instructionsTarget, source: 'owner', routing: 'owner-instructions.json', ageMin: age, createdMin: age, open: true, sortAt: Date.parse(i.set_at || '') || 0 });
  }
  for (const f of forwards) {
    const age = ageMinOf(f.at, now);
    rows.push({ kind: 'forward', id: 'console', title: firstLine(f.text), state: f.ok === false ? 'FAILED' : 'SENT', agentId: f.to, to: f.to, source: f.from || 'owner', routing: 'forwarded from the console', ageMin: age, createdMin: age, open: false, sortAt: Date.parse(f.at || '') || 0 });
  }
  rows.sort((a, b) => b.sortAt - a.sortAt);
  return { rows: rows.slice(0, limit), full, counts: { open: rows.filter((r) => r.kind === 'task' && r.open).length, instructions: instructions.length, forwards: forwards.length } };
}

module.exports = { parseOwnerInstructions, buildRoutingRows, OPEN_STATES };
