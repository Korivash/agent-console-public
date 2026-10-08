'use strict';

const SAVE_LINE = 'Restart coming: save your current state now - append progress, open items and next steps to memory.md and task.md in your folder, then reply SAVED.';

function saveRunningAgents(agents, ptys) {
  const saved = [];
  for (const agent of agents || []) {
    if (!agent || agent.kind === 'pipeline' || !ptys.isRunning(agent.name)) continue;
    if (ptys.send(agent.name, SAVE_LINE)) saved.push(agent.name);
  }
  return saved;
}

module.exports = { SAVE_LINE, saveRunningAgents };
