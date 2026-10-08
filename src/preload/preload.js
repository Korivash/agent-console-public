'use strict';
// Narrow bridge: the renderer can only drive agent PTYs through these calls.
const { contextBridge, ipcRenderer } = require('electron');

function on(channel, cb) {
  const h = (_e, ...args) => cb(...args);
  ipcRenderer.on(channel, h);
  return () => ipcRenderer.removeListener(channel, h);
}

contextBridge.exposeInMainWorld('agentConsole', {
  listAgents: () => ipcRenderer.invoke('agents:list'),
  setupState: (opts) => ipcRenderer.invoke('setup:state', opts),
  addAgent: (agent) => ipcRenderer.invoke('setup:addAgent', agent),
  removeAgent: (name) => ipcRenderer.invoke('setup:removeAgent', name),
  pickFolder: () => ipcRenderer.invoke('setup:pickFolder'),
  setModel: (name, model) => ipcRenderer.invoke('models:set', name, model),
  reloadAgents: () => ipcRenderer.invoke('agents:reload'),
  getUsage: () => ipcRenderer.invoke('usage:get'),
  start: (name, opts) => ipcRenderer.invoke('pty:start', name, opts),
  stop: (name) => ipcRenderer.invoke('pty:stop', name),
  kill: (name) => ipcRenderer.invoke('pty:kill', name),
  restart: (name, opts) => ipcRenderer.invoke('pty:restart', name, opts),
  startAll: (opts) => ipcRenderer.invoke('pty:startAll', opts),
  stopAll: () => ipcRenderer.invoke('pty:stopAll'),
  saveAll: () => ipcRenderer.invoke('pty:saveAll'),
  write: (name, data) => ipcRenderer.send('pty:write', name, data),
  resize: (name, cols, rows) => ipcRenderer.send('pty:resize', name, cols, rows),
  send: (name, text) => ipcRenderer.invoke('pty:send', name, text),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (partial) => ipcRenderer.invoke('settings:set', partial),
  getActivity: (name, taskId) => ipcRenderer.invoke('activity:get', name, taskId),
  brainSnapshot: () => ipcRenderer.invoke('brain:snapshot'),
  onBrainEvents: (cb) => on('brain:events', cb),
  onBrainOnyx: (cb) => on('brain:onyx', cb),
  refreshHub: () => ipcRenderer.invoke('hub:refresh'),
  openFolder: (name) => ipcRenderer.invoke('app:openFolder', name),
  onData: (cb) => on('pty:data', cb),
  onStatus: (cb) => on('pty:status', cb),
  onAgentsUpdated: (cb) => on('agents:updated', cb),
  onError: (cb) => on('app:error', cb),
  onTasks: (cb) => on('hub:tasks', cb),
  // Pipeline Guardian (read-only status; Wake types a nudge line into an agent's own terminal).
  guardianSnapshot: () => ipcRenderer.invoke('guardian:snapshot'),
  guardianRefresh: () => ipcRenderer.invoke('guardian:refresh'),
  wakeAgent: (name) => ipcRenderer.invoke('guardian:wake', name),
  setAutoWake: (name, on) => ipcRenderer.invoke('guardian:autoWake', name, on),
  onGuardian: (cb) => on('guardian:status', cb),
  // Boss routing: owner requests and where the lead routed them; forward a line to one agent's terminal.
  routingSnapshot: () => ipcRenderer.invoke('routing:snapshot'),
  forwardLine: (name, text) => ipcRenderer.invoke('routing:forward', name, text),
});
