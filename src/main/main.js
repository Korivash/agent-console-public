'use strict';
const path = require('path');
const fs = require('fs');
const { app, BrowserWindow, ipcMain, Menu, shell, dialog } = require('electron');
const { loadConfig, migrateOwnerConfig } = require('../shared/config');
const Theme = require('../shared/theme');
const Providers = require('../shared/providers');
const { PtyManager } = require('./pty-manager');
const { HubPoller } = require('./hub');
const { ActivityReader } = require('./activity');
const { BrainFeed } = require('./brain');
const { createControlServer } = require('./control-server');
const Layout = require('../shared/layout');
const { Guardian, loadGuardianConfig } = require('./guardian');
const { CrewDocs } = require('./crew-docs');
const { buildRoutingRows, parseOwnerInstructions } = require('../shared/routing');
const { crewIdToName } = require('../shared/tasks');
const log = require('./log');
const { saveRunningAgents } = require('../shared/save-all');
const { watchConfig } = require('./config-watch');
const { readGeminiUsage } = require('../shared/usage');

const ROOT = path.join(__dirname, '..', '..');
const PROVIDERS = Providers.loadProviders(path.join(ROOT, 'config', 'providers.json'));
const SMOKE = process.argv.includes('--smoke');
const ST_IDX = process.argv.indexOf('--selftest');
let SELFTEST = ST_IDX > 0 ? (process.argv[ST_IDX + 1] || null) : null;
const SHOT_IDX = process.argv.indexOf('--screenshot');
const SHOT = SHOT_IDX > 0 && !!process.argv[SHOT_IDX + 1];
const TEST_MODE = !!(SELFTEST || SHOT); // hidden-window runs: never write the live config, log or control file
if (TEST_MODE) app.setPath('userData', path.join(process.env.TEMP || require('os').tmpdir(), 'agent-console-selftest')); // never touch the owner's instance/settings
// `--config <file>` overrides the user config (dev aid: screenshot the first-run setup against an empty file).
const CFG_IDX = process.argv.indexOf('--config');
const CONFIG_PATH = CFG_IDX > 0 && process.argv[CFG_IDX + 1] ? path.resolve(process.argv[CFG_IDX + 1]) : path.join(app.getPath('appData'), 'agent-console', 'config.json');
log.init(TEST_MODE ? app.getPath('userData') : path.join(app.getPath('appData'), 'agent-console'));
// Registering these suppresses Electron's native "A JavaScript error occurred" dialog; show it in-app instead.
function reportError(kind, e) {
  log.error(kind, e instanceof Error ? e : String(e));
  try { if (win && !win.isDestroyed()) win.webContents.send('app:error', `${kind}: ${(e && e.message) || e}`); } catch { /* ignore */ }
}
process.on('uncaughtException', (e) => reportError('uncaughtException', e));
process.on('unhandledRejection', (e) => reportError('unhandledRejection', e));

// Local only: no remote content, no servers. Single instance.
if (!SMOKE && !SELFTEST && !SHOT && !app.requestSingleInstanceLock()) app.quit();

const SZ = process.argv.indexOf('--size'); // dev aid for hidden screenshots: --size 1280x720
const SIZE = (SZ > 0 && /^\d+x\d+$/.test(process.argv[SZ + 1] || '') ? process.argv[SZ + 1].split('x').map(Number) : [1500, 900]);
let win = null;
let quitConfirmed = false;
function ensureConfig() {
  const localProfile = path.join(ROOT, 'profiles', 'owner.json');
  if (fs.existsSync(CONFIG_PATH)) {
    if (!TEST_MODE) migrateOwnerConfig({ configPath: CONFIG_PATH, profilePath: localProfile });
    return;
  }
  if (TEST_MODE) return; // a missing config simply shows the first-run setup in the hidden window
  fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
  if (!migrateOwnerConfig({ configPath: CONFIG_PATH, profilePath: localProfile,
    agentsRoot: process.env.AGENT_CONSOLE_AGENTS_ROOT || '', settingsPath: path.join(app.getPath('userData'), 'settings.json') })) {
    fs.writeFileSync(CONFIG_PATH, JSON.stringify({ agents: [] }, null, 2));
  }
}
ensureConfig();
let cfg = loadConfig(CONFIG_PATH);
if (ST_IDX > 0 && !SELFTEST) SELFTEST = cfg.agents[0] && cfg.agents[0].name;
const ptys = new PtyManager();
let hub = null;
let activity = null;
let brain = null;
let controlServer = null;
let detectedCli = {};
let guardian = null;
let crewDocs = null;
let configWatcher = null;
const forwards = []; // lines forwarded from the console to an agent (shown in the Routing view)

// ---- settings (userData/settings.json) ----
const SETTINGS_DEFAULT = { autoStart: [], autoStartAll: true, continueOnAutoStart: true, split: { mode: 1, agents: [] }, layouts: {}, autoWake: {}, fontSize: 14, agentModels: {}, sidebarHidden: false };
function settingsPath() { return path.join(app.getPath('userData'), 'settings.json'); }
/** Merge raw settings over defaults and validate the appearance block (hex only; corrupt -> safe defaults). */
function normalizeSettings(raw) {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const s = { ...SETTINGS_DEFAULT, ...r };
  if (!Array.isArray(s.autoStart)) s.autoStart = [];
  if (!s.agentModels || typeof s.agentModels !== 'object' || Array.isArray(s.agentModels)) s.agentModels = {};
  s.sidebarHidden = s.sidebarHidden === true;
  if (!s.layouts || typeof s.layouts !== 'object' || Array.isArray(s.layouts)) s.layouts = {};
  if (!s.autoWake || typeof s.autoWake !== 'object' || Array.isArray(s.autoWake)) s.autoWake = {};
  s.split = Layout.normalizeSplit(s.split);
  s.appearance = Theme.sanitizeAppearance(r.appearance, r.fontSize);
  s.fontSize = s.appearance.termFontSize; // legacy key kept in sync with the terminal font size
  return s;
}
function loadSettings() {
  try { return normalizeSettings(JSON.parse(fs.readFileSync(settingsPath(), 'utf8'))); } catch { return normalizeSettings({}); }
}
function saveSettings(s) {
  try { fs.mkdirSync(app.getPath('userData'), { recursive: true }); fs.writeFileSync(settingsPath(), JSON.stringify(s, null, 2)); } catch { /* ignore */ }
  return s;
}

function agentByName(name) { return cfg.agents.find((a) => a.name === name) || null; }
/** The agent with the model chosen in the UI applied (settings.agentModels). Same provider: keep the agent's own exe/args. */
function effectiveAgent(agent) {
  const choice = loadSettings().agentModels[agent.name];
  const model = choice && Providers.findModel(PROVIDERS, choice.model);
  const provider = model && PROVIDERS.find((p) => p.id === model.provider);
  if (!provider) return agent;
  const sameFamily = provider.id === agent.provider;
  const args = sameFamily
    ? (() => { const out = agent.args.slice(); const at = out.indexOf('--model'); if (at >= 0 && out[at + 1]) out[at + 1] = model.model; else out.unshift('--model', model.model); return out; })()
    : provider.args.map((arg) => arg.replaceAll('{model}', model.model));
  return { ...agent, provider: provider.id, model: model.model, exe: sameFamily ? agent.exe : (provider.exe || agent.exe), args };
}
function send(channel, ...args) { if (win && !win.isDestroyed()) win.webContents.send(channel, ...args); }
function runningCount() { return Object.values(ptys.snapshot()).filter((s) => s.status !== 'stopped').length; }

function createWindow() {
  win = new BrowserWindow({
    width: SIZE[0], height: SIZE[1], minWidth: 720, minHeight: 480,
    backgroundColor: '#1b1b1d', title: 'Agent Console', show: false,
    webPreferences: {
      backgroundThrottling: !(SELFTEST || SHOT),
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true,
      webSecurity: true, spellcheck: false,
    },
  });
  Menu.setApplicationMenu(null);
  win.loadFile(path.join(ROOT, 'src', 'renderer', 'index.html'), TEST_MODE ? { query: { selftest: '1' } } : undefined); // hidden runs get the window.__ac debug hook
  if (!SELFTEST && !SHOT) win.once('ready-to-show', () => win.show()); // selftest/screenshot windows are never shown
  win.webContents.on('render-process-gone', (_e, d) => log.error('render-process-gone', d));
  win.webContents.on('console-message', (ev) => { if (ev.level === 'error' || ev.level === 3) log.error('renderer console', ev.message); });
  // Dev aid: `electron . --screenshot out.png` captures the window after load and quits.
  const shotIdx = process.argv.indexOf('--screenshot');
  if (shotIdx > 0 && process.argv[shotIdx + 1]) {
    win.webContents.on('console-message', (ev) => process.stdout.write(`[renderer:${ev.level}] ${ev.message}\n`));
    win.webContents.once('did-finish-load', () => setTimeout(async () => {
      // Show a live terminal in the capture using a harmless command instead of claude.
      const demo = cfg.agents[0];
      if (demo) ptys.start(demo, { exe: 'cmd.exe', args: ['/k', 'echo [demo] PTY is live in Electron'], cols: 120, rows: 30 });
      await new Promise((r) => setTimeout(r, 1500));
      // Optional `--select <agent>` clicks that sidebar row first (pipeline agents show the activity pane).
      const selIdx = process.argv.indexOf('--select');
      if (selIdx > 0 && process.argv[selIdx + 1]) {
        const want = JSON.stringify(process.argv[selIdx + 1]);
        await win.webContents.executeJavaScript(`[...document.querySelectorAll('#sidebar .agent')].find((r) => r.querySelector('.name > span').textContent === ${want})?.click()`);
        await new Promise((r) => setTimeout(r, 4000));
      }
      const evIdx = process.argv.indexOf('--shot-eval');
      if (evIdx > 0 && process.argv[evIdx + 1]) { try { await win.webContents.executeJavaScript(process.argv[evIdx + 1]); } catch (e) { process.stdout.write(`shot-eval failed: ${e.message}
`); } await new Promise((r) => setTimeout(r, 3500)); }
      // `--shot-click "<selector>;<selector>"` clicks each element with real input events (not element.click()), 700 ms apart.
      const clIdx = process.argv.indexOf('--shot-click');
      if (clIdx > 0 && process.argv[clIdx + 1]) {
        for (const sel of process.argv[clIdx + 1].split(';').map((s) => s.trim()).filter(Boolean)) {
          let rect = null;
          try { rect = await win.webContents.executeJavaScript(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height }; })()`); } catch { /* ignore */ }
          if (!rect || !rect.w) { process.stdout.write(`shot-click: ${sel} not found\n`); continue; }
          const x = Math.round(rect.x), y = Math.round(rect.y);
          win.webContents.sendInputEvent({ type: 'mouseMove', x, y });
          win.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
          win.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
          process.stdout.write(`shot-click: ${sel} at ${x},${y}\n`);
          await new Promise((r) => setTimeout(r, 700));
        }
        await new Promise((r) => setTimeout(r, 1200));
      }
      // `--shot-keys "<text>"` types the text with real key events (space included) into whatever has focus.
      const kIdx = process.argv.indexOf('--shot-keys');
      if (kIdx > 0 && process.argv[kIdx + 1]) {
        for (const ch of process.argv[kIdx + 1]) {
          const keyCode = ch === ' ' ? 'Space' : ch;
          win.webContents.sendInputEvent({ type: 'keyDown', keyCode });
          win.webContents.sendInputEvent({ type: 'char', keyCode: ch });
          win.webContents.sendInputEvent({ type: 'keyUp', keyCode });
          await new Promise((r) => setTimeout(r, 60));
        }
        await new Promise((r) => setTimeout(r, 1200));
      }
      win.webContents.invalidate(); await new Promise((r) => setTimeout(r, 400)); // hidden windows can hand back a stale frame
      try { fs.writeFileSync(path.resolve(process.argv[shotIdx + 1]), (await win.capturePage()).toPNG()); } catch { /* ignore */ }
      app.quit();
    }, 2500));
  }
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  // Closing the window kills every agent session: ask first when something is running (never in hidden test runs).
  win.on('close', (e) => {
    if (quitConfirmed || SMOKE || TEST_MODE) return;
    const n = runningCount();
    if (!n) return;
    e.preventDefault();
    const pick = dialog.showMessageBoxSync(win, { type: 'warning', buttons: ['Quit and stop them', 'Keep running'], defaultId: 1, cancelId: 1, noLink: true,
      title: 'Agent Console', message: `${n} agent session${n === 1 ? ' is' : 's are'} still running.`, detail: 'Quitting the console stops every agent (Ctrl+C, then kill). Their conversations can be resumed later with Resume.' });
    if (pick === 0) { quitConfirmed = true; setImmediate(() => { if (win && !win.isDestroyed()) win.close(); }); }
  });
  win.on('closed', () => { win = null; });
}

// ---- IPC (narrow API) ----
// Handlers never throw to the renderer silently: exceptions are logged and returned as { ok:false, error }.
const handle = (ch, fn) => ipcMain.handle(ch, async (...a) => {
  try { return await fn(...a); } catch (e) { log.error(`ipc ${ch}`, e); return { ok: false, error: `${ch} failed: ${e.message}` }; }
});
const on = (ch, fn) => ipcMain.on(ch, (...a) => { try { fn(...a); } catch (e) { log.error(`ipc ${ch}`, e); } });
const listPayload = () => ({ agents: cfg.agents.map((a) => ({ ...a, ...effectiveAgent(a) })), pipeline: cfg.pipeline, statuses: ptys.snapshot(), tasks: hub ? hub.last : {}, providers: PROVIDERS, plugins: cfg.plugins, configPath: CONFIG_PATH });
function reloadConfig() { cfg = loadConfig(CONFIG_PATH); if (hub) hub.cfg = cfg; if (activity) activity.cfg = cfg; if (brain) brain.cfg = cfg; send('agents:updated', listPayload()); return cfg; }
handle('agents:list', listPayload);
handle('agents:reload', () => { reloadConfig(); return listPayload(); });
const CLI_NAMES = ['claude', 'codex', 'gemini', 'agy'];
handle('setup:state', async (_e, opts) => {
  // CLI detection spawns where.exe four times: only on first run or when the Manage agents screen asks for it.
  if (!cfg.agents.length || (opts && opts.detect)) {
    const { execFile } = require('child_process'); const cli = {};
    await Promise.all(CLI_NAMES.map((name) => new Promise((resolve) => execFile('where.exe', [name], { windowsHide: true }, (e, out) => { cli[name] = !e && !!String(out).trim(); resolve(); }))));
    detectedCli = cli;
  }
  return { configured: cfg.agents.length > 0, agents: cfg.agents, cli: detectedCli, providers: PROVIDERS, configPath: CONFIG_PATH };
});
/** Read the raw user config (never the normalized one) so unknown keys survive a save. */
function readRawConfig() { try { const j = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')); return j && typeof j === 'object' && !Array.isArray(j) ? j : {}; } catch { return {}; } }
function writeRawConfig(raw) { fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true }); fs.writeFileSync(CONFIG_PATH, JSON.stringify(raw, null, 2)); reloadConfig(); }
const SETUP_PROVIDERS = ['Claude Code', 'Codex', 'Gemini'];
handle('setup:addAgent', (_e, raw) => {
  const a = raw || {}; const name = String(a.name || '').trim(); const cwd = String(a.cwd || '').trim();
  if (!/^[\w .-]{1,40}$/.test(name)) return { ok: false, error: 'Name: 1-40 letters, digits, spaces, dots or dashes.' };
  if (!SETUP_PROVIDERS.includes(a.provider)) return { ok: false, error: 'Pick a supported provider.' };
  let isDir = false; try { isDir = fs.statSync(cwd).isDirectory(); } catch { /* missing */ }
  if (!isDir) return { ok: false, error: `Folder not found: ${cwd || '(empty)'}` };
  const model = String(a.model || '').trim(); if (model && !/^[\w.:/-]{1,80}$/.test(model)) return { ok: false, error: 'Model id contains unsupported characters.' };
  const exe = ({ 'Claude Code': 'claude', Codex: 'codex', Gemini: detectedCli.gemini || !detectedCli.agy ? 'gemini' : 'agy' })[a.provider];
  const rawCfg = readRawConfig();
  const list = (Array.isArray(rawCfg.agents) ? rawCfg.agents : []).filter((x) => x && String(x.name || '').toLowerCase() !== name.toLowerCase());
  if (cfg.agents.some((x) => x.name.toLowerCase() === name.toLowerCase()) && !a.replace) return { ok: false, error: `An agent named ${name} already exists.` };
  list.push({ name, cwd, provider: a.provider, model, exe, color: /^#[0-9a-f]{6}$/i.test(a.color) ? a.color.toLowerCase() : '#6ea8fe' });
  rawCfg.agents = list; writeRawConfig(rawCfg);
  return { ok: true, agents: cfg.agents };
});
handle('setup:removeAgent', async (_e, rawName) => {
  const name = String(rawName || ''); const agent = agentByName(name);
  if (!agent) return { ok: false, error: 'unknown agent' };
  const rawCfg = readRawConfig();
  const inList = (k) => Array.isArray(rawCfg[k]) && rawCfg[k].some((x) => x && String(x.name || '').toLowerCase() === name.toLowerCase());
  if (!inList('agents') && !inList('extraAgents')) return { ok: false, error: `${name} comes from ${rawCfg.openAgentScript ? 'the agent script' : 'elsewhere'}; remove it there.` };
  if (ptys.isRunning(name)) { ptys.kill(name); await new Promise((r) => setTimeout(r, 300)); }
  for (const k of ['agents', 'extraAgents']) if (Array.isArray(rawCfg[k])) rawCfg[k] = rawCfg[k].filter((x) => !(x && String(x.name || '').toLowerCase() === name.toLowerCase()));
  writeRawConfig(rawCfg);
  const s = loadSettings(); delete s.agentModels[name]; s.autoStart = s.autoStart.filter((n) => n !== name); saveSettings(s);
  return { ok: true, agents: cfg.agents };
});
handle('setup:pickFolder', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'], title: 'Choose the agent project folder' });
  return { ok: true, path: r.canceled || !r.filePaths.length ? null : r.filePaths[0] };
});
// Read-only pipeline activity: the renderer passes only an agent name and a task id.
handle('activity:get', (_e, name, taskId) => (activity ? activity.get(String(name || ''), String(taskId || '')) : { ok: false, error: 'not ready' }));
// Pipeline Brain: read-only event feed. The renderer gets a snapshot, then batches pushed by main.
handle('brain:snapshot', () => (brain ? brain.snapshot() : { events: [], onyx: [], skipped: 0 }));
handle('pty:start', (_e, name, opts) => {
  const base = agentByName(name); const a = base && effectiveAgent(base);
  const r = !a ? { ok: false, error: 'unknown agent' }
    : !fs.existsSync(a.cwd) ? { ok: false, error: `folder missing: ${a.cwd}` }
    : ptys.start(a, opts || {});
  if (r.ok === false) log.info(`start ${name}${opts && opts.continue ? ' (resume)' : ''} refused: ${r.error}`);
  return r;
});
handle('pty:stop', (_e, name) => ptys.stop(name));
handle('pty:kill', (_e, name) => ptys.kill(name));
handle('pty:restart', async (_e, name, opts) => { const a = agentByName(name); return a ? ptys.restart(effectiveAgent(a), opts || {}) : { ok: false, error: 'unknown agent' }; });
on('pty:write', (_e, name, data) => { if (typeof data === 'string') ptys.write(name, data); });
on('pty:resize', (_e, name, cols, rows) => ptys.resize(name, Number(cols) | 0, Number(rows) | 0));
handle('pty:send', (_e, name, text) => ptys.send(name, String(text || '')));
handle('pty:saveAll', () => saveRunningAgents(cfg.agents, ptys));
handle('usage:get', () => readGeminiUsage(cfg.paths.geminiQuota || '', [cfg.paths.geminiBudget].filter(Boolean)));
handle('pty:startAll', (_e, opts) => cfg.agents.map((a) => ({ name: a.name, ...(ptys.isRunning(a.name) ? { ok: true, skipped: true } : ptys.start(effectiveAgent(a), opts || {})) })));
handle('pty:stopAll', () => ptys.stopAll());
// The grid layout is remembered per config profile: `split` is resolved for this profile on read and stored under layouts[profile] on write.
handle('settings:get', () => { const s = loadSettings(); return { ...s, split: Layout.splitForProfile(s, CONFIG_PATH) }; });
handle('models:set', (_e, name, modelId) => {
  const agent = agentByName(name); const choice = Providers.findModel(PROVIDERS, modelId);
  if (!agent || !choice) return { ok: false, error: 'unknown agent or model' };
  const s = loadSettings(); s.agentModels[name] = { provider: choice.provider, model: choice.model }; saveSettings(s);
  return { ok: true, agent: { ...agent, ...effectiveAgent(agent) }, restartRequired: true };
});
handle('settings:set', (_e, partial) => {
  const p = { ...(partial || {}) };
  if (p.appearance) p.appearance = Theme.sanitizeAppearance(p.appearance);
  else if (p.fontSize != null) p.appearance = Theme.sanitizeAppearance({ ...loadSettings().appearance, termFontSize: p.fontSize });
  let merged = { ...loadSettings(), ...p };
  if (p.split) merged = Layout.withSplit(merged, CONFIG_PATH, p.split);
  const saved = saveSettings(normalizeSettings(merged));
  return { ...saved, split: Layout.splitForProfile(saved, CONFIG_PATH) };
});
// ---- Pipeline Guardian + Boss routing (read-only data; Wake/forward only type into an agent's own terminal) ----
handle('guardian:snapshot', () => (guardian ? guardian.snapshot : null));
handle('guardian:refresh', async () => (guardian ? guardian.tick() : null));
handle('guardian:wake', (_e, name) => { if (!guardian) return { ok: false, error: 'guardian off' }; if (!agentByName(String(name))) return { ok: false, error: 'unknown agent' }; return guardian.wake(String(name), { reason: 'manual' }); });
handle('guardian:autoWake', (_e, name, on) => {
  if (!agentByName(String(name))) return { ok: false, error: 'unknown agent' };
  const s = loadSettings(); if (on) s.autoWake[String(name)] = true; else delete s.autoWake[String(name)]; saveSettings(s);
  return { ok: true, autoWake: s.autoWake };
});
handle('routing:snapshot', async () => {
  const docs = crewDocs ? await crewDocs.tasks() : { docs: null, full: false, error: 'crew board not configured' };
  const srcs = (guardian && guardian.cfg.sources) || {};
  let instructions = []; try { if (srcs.ownerInstructions) instructions = parseOwnerInstructions(fs.readFileSync(srcs.ownerInstructions, 'utf8')); } catch { /* optional */ }
  let crewAgents = hub && hub.lastCrewAgents;
  if (!crewAgents && cfg.hub.crewAgents) { try { crewAgents = JSON.parse(fs.readFileSync(cfg.hub.crewAgents, 'utf8')); } catch { /* optional */ } }
  const idToName = crewIdToName(crewAgents);
  return { ...buildRoutingRows({ tasks: docs.docs || [], instructions, forwards, idToName, instructionsTarget: srcs.instructionsTarget || 'instructions' }), error: docs.error || null, at: new Date().toISOString() };
});
handle('routing:forward', (_e, name, text) => {
  const to = String(name || ''); const line = String(text || '').replace(/[\x00-\x1f\x7f]+/g, ' ').trim(); // one plain line: no Enter/ESC/Ctrl-C into the agent
  if (!agentByName(to)) return { ok: false, error: 'unknown agent' };
  if (!line) return { ok: false, error: 'nothing to send' };
  if (!ptys.isRunning(to)) return { ok: false, error: `${to} is not running` };
  const ok = ptys.send(to, line);
  forwards.push({ at: new Date().toISOString(), to, text: line, from: 'owner (console)', ok: !!ok }); if (forwards.length > 100) forwards.shift();
  log.info(`forward to ${to}: ${line.slice(0, 120)}`);
  return ok ? { ok: true } : { ok: false, error: 'write failed' };
});
handle('hub:refresh', async () => { if (hub) await hub.refresh(); return hub ? hub.last : {}; });
handle('app:openFolder', (_e, name) => { const a = agentByName(name); if (a && fs.existsSync(a.cwd)) shell.openPath(a.cwd); });

ptys.on('data', (name, data) => send('pty:data', name, data));
ptys.on('status', (name, status, meta) => send('pty:status', name, status, { ...(meta || {}), crashLoop: ptys.crashInfo(name) }));

// ---- smoke mode: verify the PTY module loads inside Electron, run a harmless command, exit ----
async function smoke() {
  const out = [];
  try {
    const agent = { name: 'smoke', cwd: ROOT, exe: 'cmd.exe', args: ['/c', 'echo ok'], model: 'none' };
    ptys.on('data', (_n, d) => out.push(d));
    const exit = new Promise((resolve) => ptys.once('exit', (_n, code) => resolve(code)));
    const r = ptys.start(agent, { cols: 80, rows: 24 });
    if (!r.ok) throw new Error(r.error);
    const code = await Promise.race([exit, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 15000))]);
    const text = out.join('');
    const ok = /ok/.test(text);
    process.stdout.write(`SMOKE ${ok ? 'PASS' : 'FAIL'} exit=${code} electron=${process.versions.electron} node=${process.versions.node} agents=${cfg.agents.length} pipeline=${cfg.pipeline.length}\n`);
    app.exit(ok ? 0 : 1);
  } catch (e) {
    process.stdout.write(`SMOKE FAIL ${e.message}\n`);
    app.exit(1);
  }
}

// ---- selftest: drives the REAL renderer path in a hidden window (never shown) ----
async function selftest(name) {
  const lines = [];
  const say = (m) => { lines.push(`${new Date().toISOString()} ${m}`); };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const ex = (code) => win.webContents.executeJavaScript(code);
  let pass = false;
  try {
    say(`selftest ${name} electron=${process.versions.electron} node=${process.versions.node}`);
    if (!agentByName(name)) throw new Error(`unknown agent ${name}`);
    await new Promise((res) => win.webContents.once('did-finish-load', res));
    await sleep(1500);
    const dbg = `window.__ac`;
    if (!(await ex(`!!${dbg}`))) throw new Error('renderer debug hook missing (UI failed to boot)');
    say('UI loaded');
    const other = cfg.agents.find((a) => a.name !== name);
    await ex(`${dbg}.setView('terminals')`); // the app opens on the Brain tab
    await sleep(300);
    await ex(`${dbg}.select(${JSON.stringify(name)})`);
    await sleep(500);
    await ex(`document.querySelector('.term-wrap[data-agent=${JSON.stringify(name)}] button[data-act=start]').click()`);
    say('clicked Start');
    await sleep(8000);
    const st1 = await ex(`${dbg}.report(${JSON.stringify(name)})`);
    say(`after 8s: ${JSON.stringify(st1)}`);
    const started = ptys.isRunning(name);
    say(`main pty running=${started} pid=${(ptys.snapshot()[name] || {}).pid}`);
    // switch agents; output must keep flowing into the hidden terminal
    const before = st1.bufferChars;
    if (other) await ex(`${dbg}.select(${JSON.stringify(other.name)})`);
    ptys.resize(name, 100, 30); await sleep(300); ptys.resize(name, 120, 30); // forces claude to redraw while hidden
    await sleep(2500);
    await ex(`${dbg}.select(${JSON.stringify(name)})`);
    await sleep(800);
    const st2 = await ex(`${dbg}.report(${JSON.stringify(name)})`);
    say(`after switch away/back: ${JSON.stringify(st2)} (flowed-while-hidden: ${st2.bufferChars >= before})`);
    pass = started && st1.bufferChars > 0 && st1.status !== 'stopped' && st2.bufferChars > 0 && st2.visibleHost;
    // Stop through the real button
    await ex(`document.querySelector('.term-wrap[data-agent=${JSON.stringify(name)}] button[data-act=stop]').click()`);
    say('clicked Stop');
    for (let i = 0; i < 12 && ptys.isRunning(name); i++) await sleep(500);
    const stopped = !ptys.isRunning(name);
    say(`stop works: ${stopped}`);
    pass = pass && stopped && /Read Your \.MD Files/.test(st1.sample);
    // Resume must also send the startup prompt (falls back to a fresh start when nothing to continue).
    await ex(`document.querySelector('.term-wrap[data-agent=${JSON.stringify(name)}] button[data-act=resume]').click()`);
    say('clicked Resume');
    await sleep(9000);
    const st3 = await ex(`${dbg}.report(${JSON.stringify(name)})`);
    const resumed = ptys.isRunning(name) && /Read Your \.MD Files/.test(st3.sample);
    say(`resume sends prompt: ${resumed} ${JSON.stringify(st3.sample.slice(0, 300))}`);
    pass = pass && resumed;
  } catch (e) {
    say(`ERROR ${e.stack || e.message}`); log.error('selftest', e);
  }
  try { ptys.kill(name); } catch { /* ignore */ }
  say(`RESULT ${pass ? 'PASS' : 'FAIL'}`);
  try { fs.writeFileSync(path.join(app.getPath('userData'), 'selftest.log'), lines.join('\n') + '\n'); } catch { /* ignore */ }
  process.stdout.write(lines.join('\n') + '\n');
  setTimeout(() => app.exit(pass ? 0 : 1), 800);
}

app.whenReady().then(() => {
  if (SMOKE) return smoke();
  createWindow();
  try { configWatcher = watchConfig(CONFIG_PATH, reloadConfig); } catch (e) { log.error('config watch', e); }
  if (SELFTEST) { selftest(SELFTEST); return; }
  if (cfg.plugins.pipelineBrain) { brain = new BrainFeed(cfg, (b) => send('brain:events', b), (o) => send('brain:onyx', o)); brain.start(); }
  if (cfg.plugins.crewBoard || cfg.plugins.hubActivity) {
    hub = new HubPoller(cfg, (tasks) => { send('hub:tasks', tasks); if (brain) brain.onCrew(hub.rawTasks); });
    activity = new ActivityReader(cfg, hub); hub.start();
  }
  if (cfg.plugins.guardian) {
    // Read-only probes + hub output file. Hidden test runs write the output into their temp userData and never auto-wake.
    const guardianConfig = cfg.guardianConfig || path.join(ROOT, 'config', 'guardian.json');
    crewDocs = new CrewDocs({ storeModule: (loadGuardianConfig(guardianConfig).sources || {}).crewStore || '', crewTool: cfg.hub.crewTool });
    guardian = new Guardian({ configFile: guardianConfig, outputFile: TEST_MODE ? path.join(app.getPath('userData'), 'guardian.json') : undefined, ptys, hub, crewDocs, agents: () => cfg.agents, settings: loadSettings, testMode: TEST_MODE });
    guardian.on('status', (snap) => send('guardian:status', snap));
    guardian.on('woke', (name) => send('guardian:woke', name));
    guardian.start();
  }
  // Boot: every agent comes online (Lead only when ticked in Settings - a second lead session clashes with the main one).
  // Wait for the UI so the first agent's output (and its startup prompt) is not lost.
  // Short stagger only (owner 2026-10-03: all agents start when the console opens; a CPU spike is fine, it settles).
  win.webContents.once('did-finish-load', () => {
    if (SHOT) return; // screenshots never start real agents (a fresh profile auto-started Zuke/Thomas during a review)
    // did-finish-load fires again on a renderer reload: the control server must only start once.
    if (!SMOKE && !TEST_MODE && !controlServer) { // never in screenshot/test runs: they would overwrite + then delete the live console's control file
      if (cfg.plugins.controlEndpoint) controlServer = createControlServer({ agents: () => cfg.agents, ptys, effectiveAgent, filePath: cfg.control.controlFile || cfg.control.filePath || cfg.controlFile || path.join(app.getPath('appData'), 'agent-console', 'control.json'),
        // POST /agents/<name>/send (Operator's Discord relay) shows up in the Routing view like a console forward.
        forward: (to, line, from, ok) => { forwards.push({ at: new Date().toISOString(), to, text: line, from: `owner (${from})`, ok }); if (forwards.length > 100) forwards.shift(); log.info(`forward to ${to} via control endpoint: ${line.slice(0, 80)}`); } });
      if (controlServer) controlServer.start().catch((e) => { log.error('control server', e); controlServer = null; });
    }
    const s = loadSettings();
    const AUTOSTART_GAP_MS = 3000;
    autoStartList(s).forEach((name, i) => setTimeout(() => {
      const a = agentByName(name);
      if (a && fs.existsSync(a.cwd) && !ptys.isRunning(name) && !ptys.crashBlocked(name)) { const r = ptys.start(effectiveAgent(a), { continue: !!s.continueOnAutoStart }); if (r.ok === false) log.info(`autostart ${name} refused: ${r.error}`); }
    }, 1500 + i * AUTOSTART_GAP_MS));
  });
});

/** Agents started at boot: all non-Lead agents (unless autoStartAll is false) plus any ticked in Settings. */
function autoStartList(s) {
  const picked = new Set(s.autoStart || []);
  const all = s.autoStartAll === false ? [] : cfg.agents.filter((a) => a.group !== 'Lead').map((a) => a.name);
  return cfg.agents.map((a) => a.name).filter((n) => picked.has(n) || all.includes(n));
}

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => { quitConfirmed = true; if (configWatcher) configWatcher.close(); if (controlServer) controlServer.stop().catch(() => {}); if (hub) hub.stop(); if (brain) brain.stop(); if (guardian) guardian.stop(); ptys.dispose(); });
