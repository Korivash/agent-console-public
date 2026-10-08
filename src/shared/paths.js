'use strict';
// Read allowlist: the main process only reads files that sit under one of these
// roots (or are one of these exact files). The renderer never supplies paths.
const path = require('path');

function norm(p) { return path.resolve(String(p)).replace(/[\\/]+$/, '').toLowerCase(); }

/** roots: directories (match anything below); files: exact files. */
function buildAllowlist(paths) {
  return {
    roots: [paths.runsRoot, paths.arenaResearch, paths.shopResearch, paths.turnsDir, paths.mediaLogs].filter(Boolean).map(norm),
    files: [paths.hubAgents, paths.hubStatus, paths.loopLog, paths.geminiBudget, paths.codexBudget, paths.hubDigest,
      paths.proposals, paths.proposalDecisions, paths.teamLog, paths.fifteenMin, paths.onyxSignal].filter(Boolean).map(norm),
  };
}

function isAllowed(p, allow) {
  if (typeof p !== 'string' || !p || p.includes('\0')) return false;
  const n = norm(p);
  if (allow.files.includes(n)) return true;
  return allow.roots.some((r) => n.startsWith(r + path.sep));
}

module.exports = { buildAllowlist, isAllowed };
