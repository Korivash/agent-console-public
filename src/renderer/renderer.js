'use strict';
/* global Terminal, FitAddon, Layout */
(() => {
  const api = window.agentConsole;
  const $ = (s, r = document) => r.querySelector(s);

  const state = {
    agents: [], pipeline: [], activity: {}, taskSel: {}, statuses: {}, tasks: {}, settings: { fontSize: 14 }, plugins: {},
    view: 'brain', selected: null, mode: 1, paneAgents: Layout.normalizeSplit({}).agents, focus: false, notify: {}, providers: [], collapsed: new Set(), startedAt: {},
  };
  const terms = new Map(); // name -> { term, fit, wrap, host, head: {dot, status, buttons} }
  const sidebarRows = new Map();
  const acts = new Map(); // pipeline agent name -> { wrap, dot, status, body }
  let geminiUsage = { label: 'Gemini: n/a', status: 'na' };
  // Known groups keep a fixed order; any other group name from the config/roster follows alphabetically;
  // agents without a group (generic installs) sit in one plain "Agents" list.
  const GROUP_ORDER = ['LEAD', 'TRADING', 'ETSY', 'MEDIA', 'BUILD'];
  const GROUP_ALIAS = { Lead: 'LEAD', Trading: 'TRADING', 'Etsy/Shop': 'ETSY', Etsy: 'ETSY', Media: 'MEDIA', Engineering: 'BUILD', Build: 'BUILD' };
  const deptGroup = (a) => {
    if (a.group) return GROUP_ALIAS[a.group] || String(a.group).toUpperCase();
    const d = String(a.department || '').toUpperCase();
    return GROUP_ORDER.includes(d) ? d : (d || 'AGENTS');
  };
  const groupList = () => {
    const present = new Set(allAgents().map(deptGroup));
    const rest = [...present].filter((g) => !GROUP_ORDER.includes(g) && g !== 'AGENTS').sort();
    return GROUP_ORDER.filter((g) => present.has(g)).concat(rest, present.has('AGENTS') ? ['AGENTS'] : []);
  };
  const allAgents = () => state.agents.concat(state.pipeline);
  const isPipeline = (name) => state.pipeline.some((a) => a.name === name);
  const PSTATUS_TEXT = { running: 'running', idle: 'idle', blocked: 'blocked' };
  const pstatusOf = (name) => (state.tasks[name] && state.tasks[name].pstatus) || 'idle';

  // Terminal colors/font come from the Appearance module so a theme change reaches live terminals.
  let lastTermFont = null;
  window.Appearance.onApply(({ termTheme, termFontSize }) => {
    for (const t of terms.values()) {
      t.term.options.theme = termTheme;
      if (termFontSize !== t.term.options.fontSize) t.term.options.fontSize = termFontSize;
    }
    if (lastTermFont !== null && lastTermFont !== termFontSize) fitVisible();
    lastTermFont = termFontSize;
  });
  const STATUS_TEXT = { stopped: 'not started', idle: 'idle', working: 'working', waiting: 'needs you', limited: 'limit hit' };
  // Display status for a terminal agent: the PTY status, except a session that exited on its own with a
  // non-zero code (not via Stop/Restart) shows as "crashed" until it is started again.
  const termStatus = (name) => { const s = state.statuses[name]; if (!s) return 'stopped'; if (s.status === 'stopped' && s.exitCode != null && s.exitCode !== 0 && !s.requested) return 'crashed'; return s.status; };
  const inCrashLoop = (name) => { const s = state.statuses[name]; return !!(s && s.crashLoop && s.crashLoop.inLoop); };
  const statusText = (name) => { const s = state.statuses[name] || {}; const st = termStatus(name); if (st === 'crashed' && inCrashLoop(name)) return `crash loop: ${s.crashLoop.count} exits, auto-start paused ${s.crashLoop.backoffMin} min`; return st === 'crashed' ? `exited (code ${s.exitCode})${s.exitedAt ? ' ' + ago(s.exitedAt) : ''}` : STATUS_TEXT[st] || st; };
  const ago = (iso) => { const ms = Date.now() - Date.parse(iso); if (!Number.isFinite(ms) || ms < 0) return ''; const m = Math.floor(ms / 60000); return m < 1 ? 'just now' : m < 60 ? `${m}m ago` : `${Math.floor(m / 60)}h ${m % 60}m ago`; };

  // ---------- terminals ----------
  function ensureTerm(agent) {
    if (terms.has(agent.name)) return terms.get(agent.name);
    const term = new Terminal({
      scrollback: 5000, fontFamily: '"Cascadia Mono", "Cascadia Code", Consolas, monospace',
      fontSize: window.Appearance.current().termFontSize, theme: window.Appearance.current().termTheme, cursorBlink: true, allowProposedApi: true,
      windowsPty: { backend: 'conpty', buildNumber: 26100 },
    });
    const fit = new FitAddon.FitAddon();
    term.loadAddon(fit);

    const wrap = document.createElement('div');
    wrap.className = 'term-wrap';
    wrap.dataset.agent = agent.name;
    wrap.innerHTML = `
      <div class="term-head">
        <span class="dot"></span><span class="title"></span><select class="model-select" aria-label="Choose provider and model"></select><span class="model-tag label"></span><span class="status label"></span>
        <span class="spacer"></span>
        <button data-act="start" title="Start a fresh session">Start</button>
        <button data-act="resume" title="Start with --continue (resume last conversation)">Resume</button>
        <button data-act="restart" title="Stop, then start again">Restart</button>
        <button data-act="stop" class="danger" title="Ctrl+C twice, then kill">Stop</button>
        <button data-act="folder" title="Open the agent folder">Folder</button>
      </div>
      <div class="term-host"></div>
      <div class="term-empty" hidden><div><b></b><span class="hint"></span><span class="term-empty-actions"><button data-act="start" class="primary">Start</button><button data-act="resume">Resume last conversation</button></span></div></div>`;
    $('.title', wrap).textContent = agent.name;
    if (agent.group === 'Lead') {
      // The owner talks to the lead; this box forwards one line straight into another agent's terminal and is listed in the Routing tab.
      const fwd = document.createElement('form'); fwd.className = 'forward-bar'; fwd.autocomplete = 'off';
      fwd.innerHTML = `<span class="label">Send to agent</span><select class="fwd-target" aria-label="Agent to forward to"></select><input class="fwd-text" type="text" spellcheck="false" placeholder="Forward a line to that agent's terminal (Enter)"><button type="submit">Send</button>`;
      $('.term-head', wrap).after(fwd);
      fwd.addEventListener('submit', async (e) => {
        e.preventDefault();
        const to = $('.fwd-target', fwd).value; const input = $('.fwd-text', fwd); const text = input.value.trim();
        if (!to || !text) return;
        const r = await api.forwardLine(to, text);
        if (r && r.ok) { input.value = ''; toast(`Sent to ${to}: ${text.slice(0, 80)}`, 'info'); if (window.GuardianView) window.GuardianView.noteForward(); }
        else toast(`${to}: ${(r && r.error) || 'forward failed'}`);
      });
      wrap.classList.add('is-lead');
    }
    $('.model-tag', wrap).textContent = agent.model;
    const modelSelect = $('.model-select', wrap);
    populateModelSelect(modelSelect, agent.model);
    modelSelect.addEventListener('change', () => changeModel(agent.name, modelSelect.value));
    const host = $('.term-host', wrap);
    $('#parking').appendChild(wrap);
    term.open(host);

    term.onData((data) => api.write(agent.name, data));
    term.onResize(({ cols, rows }) => api.resize(agent.name, cols, rows));
    term.attachCustomKeyEventHandler((ev) => {
      if (ev.type !== 'keydown') return true;
      if (ev.ctrlKey && ev.shiftKey && ev.key.toLowerCase() === 'c') { const sel = term.getSelection(); if (sel) navigator.clipboard.writeText(sel); return false; }
      if (ev.ctrlKey && ev.shiftKey && ev.key.toLowerCase() === 'v') { navigator.clipboard.readText().then((t) => t && term.paste(t)); return false; }
      if (Layout.shortcutFor(ev)) return false; // Ctrl+<n> / Ctrl+Alt+<n> / Ctrl+Shift+F: handled by the window listener
      return true;
    });
    host.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const sel = term.getSelection();
      if (sel) { navigator.clipboard.writeText(sel); term.clearSelection(); }
      else navigator.clipboard.readText().then((t) => t && term.paste(t));
    });
    wrap.addEventListener('mousedown', (e) => { if (!e.target.closest('button, select')) select(agent.name, { focus: false }); });
    for (const area of ['.term-head', '.term-empty']) $(area, wrap).addEventListener('click', (e) => {
      const act = e.target.dataset && e.target.dataset.act;
      if (act) { e.stopPropagation(); doAction(act, agent.name); }
    });

    const entry = { term, fit, wrap, host, dot: $('.dot', wrap), status: $('.status', wrap), modelSelect, empty: $('.term-empty', wrap), everStarted: false };
    terms.set(agent.name, entry);
    renderTermHead(agent.name);
    populateForwardTargets();
    return entry;
  }
  /** Targets for the lead pane's forward box: every other terminal agent (pipeline agents are read-only). */
  function populateForwardTargets() {
    for (const sel of document.querySelectorAll('.forward-bar .fwd-target')) {
      const lead = sel.closest('.term-wrap').dataset.agent; const cur = sel.value;
      sel.innerHTML = state.agents.filter((a) => a.name !== lead).map((a) => `<option value="${esc(a.name)}">${esc(a.name)}</option>`).join('');
      if (cur && [...sel.options].some((o) => o.value === cur)) sel.value = cur;
    }
  }

  function fitVisible() {
    for (const [name, t] of terms) {
      if (!t.wrap.isConnected || t.wrap.closest('#parking')) continue;
      if (t.host.clientWidth < 30 || t.host.clientHeight < 30) continue;
      try { t.fit.fit(); } catch { /* not laid out yet */ }
      // Output that arrived while the wrapper was parked (display:none) is in the buffer but not painted.
      try { t.term.refresh(0, t.term.rows - 1); } catch { /* ignore */ }
      const s = state.statuses[name];
      if (s && s.status !== 'stopped') api.resize(name, t.term.cols, t.term.rows);
    }
  }

  function renderTermHead(name) {
    const t = terms.get(name); if (!t) return;
    const st = termStatus(name);
    t.dot.className = `dot ${st}`;
    t.status.textContent = statusText(name);
    const agent = state.agents.find((a) => a.name === name);
    if (agent) { t.wrap.style.setProperty('--agent-color', agent.color || '#7aa2f7'); setSelectValue(t.modelSelect, agent.model); $('.model-tag', t.wrap).textContent = `${agent.provider}: ${agent.model}`; }
    const running = st !== 'stopped' && st !== 'crashed';
    if (running) t.everStarted = true;
    for (const b of t.wrap.querySelectorAll('button[data-act]')) {
      const a = b.dataset.act;
      b.disabled = (a === 'start' || a === 'resume') ? running : (a === 'stop' || a === 'restart') ? !running : false;
    }
    // Empty state: a terminal that has nothing to show yet explains what the buttons do.
    const showEmpty = !running && !t.everStarted;
    t.empty.hidden = !showEmpty;
    t.wrap.classList.toggle('is-empty', showEmpty);
    if (showEmpty && agent) {
      $('.term-empty b', t.wrap).textContent = `${agent.name} is not running`;
      $('.term-empty .hint', t.wrap).textContent = st === 'crashed' ? `The last session exited with code ${(state.statuses[name] || {}).exitCode}. Check the folder and the CLI, then start again.`
        : `${agent.provider} in ${agent.cwd}${agent.model ? ` using ${agent.model}` : ''}.`;
    }
  }

  /** Select a value; when the agent runs a model that is not in providers.json, list it so the control is truthful. */
  function setSelectValue(sel, value) {
    sel.value = value;
    if (sel.value === value && value) return;
    let grp = sel.querySelector('optgroup[data-custom]');
    if (!grp) { grp = document.createElement('optgroup'); grp.label = 'From config'; grp.dataset.custom = '1'; sel.prepend(grp); }
    grp.innerHTML = ''; const o = document.createElement('option'); o.value = value || ''; o.textContent = value || 'CLI default'; grp.appendChild(o);
    sel.value = value || '';
  }
  function populateModelSelect(sel, current) {
    sel.innerHTML = '';
    for (const provider of state.providers) {
      const group = document.createElement('optgroup'); group.label = provider.label;
      for (const model of provider.models) { const o = document.createElement('option'); o.value = model.id; o.textContent = model.label; group.appendChild(o); }
      sel.appendChild(group);
    }
    setSelectValue(sel, current);
  }
  async function changeModel(name, model) {
    const agent = state.agents.find((a) => a.name === name);
    if (!agent || agent.model === model) { renderTermHead(name); return; }
    const result = await api.setModel(name, model);
    if (!result || result.ok === false) { toast(`${name}: ${result && result.error || 'model change failed'}`); renderTermHead(name); return; }
    Object.assign(agent, result.agent);
    renderSidebar(); renderTermHead(name);
    const running = termStatus(name) !== 'stopped' && termStatus(name) !== 'crashed';
    if (running && confirm(`${name} will use ${agent.provider} / ${agent.model} after a restart. Restart now?`)) doAction('restart', name);
    else toast(`${name}: ${agent.provider} / ${agent.model} saved${running ? '; restart to apply' : ' for the next start'}`, 'info');
  }
  /** Sidebar model chip: jump to that agent's terminal and open the model picker (clicking the chip used to re-set the same model). */
  function openModelPicker(name) {
    setView('terminals'); select(name, { focus: false });
    const t = terms.get(name); if (!t) return;
    t.modelSelect.focus();
    try { t.modelSelect.showPicker(); } catch { /* needs a user gesture in some builds */ }
  }

  function toast(msg, kind = 'error') {
    const el = document.createElement('div');
    el.className = `toast ${kind}`; el.textContent = msg;
    $('#toasts').appendChild(el);
    setTimeout(() => el.remove(), kind === 'info' ? 6000 : 10000);
  }
  async function doAction(act, name) {
    const t = terms.get(name);
    let r;
    try { r = await doActionInner(act, name, t); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
    if (r && r.ok === false) { toast(`${name}: ${r.error}`); if (t) t.term.writeln(`\r\n\x1b[31m[console] ${r.error}\x1b[0m`); }
    if ((act === 'start' || act === 'resume' || act === 'restart') && t && !(r && r.ok === false)) { t.term.focus(); }
  }
  async function doActionInner(act, name, t) {
    let r;
    const dims = t ? { cols: t.term.cols, rows: t.term.rows } : {};
    // Clear before starting: clearing afterwards could wipe the first output (banner + startup prompt).
    if ((act === 'start' || act === 'resume' || act === 'restart') && t) t.term.clear();
    if (act === 'start') r = await api.start(name, dims);
    else if (act === 'resume') r = await api.start(name, { ...dims, continue: true });
    else if (act === 'restart') r = await api.restart(name, dims);
    else if (act === 'stop') r = await api.stop(name);
    else if (act === 'folder') return api.openFolder(name);
    if (r && r.ok === false && t) t.term.writeln(`\r\n\x1b[31m[console] ${r.error}\x1b[0m`);
    if ((act === 'start' || act === 'resume' || act === 'restart') && t) t.term.focus();
  }

  // ---------- panes / layout ----------
  const splitState = () => ({ mode: state.mode, agents: state.paneAgents, focus: state.focus });
  function visibleAgents() { return Layout.visiblePanes(splitState(), state.selected); }
  const DRAG_PANE = 'text/agent-console-pane', DRAG_AGENT = 'text/agent-console-agent';
  const hasDrag = (e) => [...(e.dataTransfer ? e.dataTransfer.types : [])].some((t) => t === DRAG_PANE || t === DRAG_AGENT);

  function renderPanes() {
    if (state.view !== 'terminals') { renderSidebar(); return; } // terminals are only laid out while their tab is open
    const panes = $('#panes');
    const wanted = visibleAgents();
    const focusOn = state.focus && state.mode > 1;
    panes.className = `grid-${wanted.length === 1 ? 1 : state.mode}${focusOn ? ' focus-mode' : ''}`;
    // Park every wrapper first, then place the wanted ones (xterm instances live on; nothing is re-created).
    for (const t of terms.values()) if (!t.wrap.closest('#parking')) $('#parking').appendChild(t.wrap);
    for (const t of acts.values()) if (!t.wrap.closest('#parking')) $('#parking').appendChild(t.wrap);
    panes.innerHTML = '';
    const grid = state.paneAgents.slice(0, state.mode);
    wanted.forEach((name, i) => {
      const paneIndex = focusOn ? Math.max(0, grid.indexOf(name)) : i;
      const pane = document.createElement('div');
      pane.className = 'pane' + (name && name === state.selected ? ' focused' : '');
      pane.dataset.pane = String(paneIndex);
      if (state.mode > 1) {
        const bar = document.createElement('div');
        bar.className = 'pane-bar';
        bar.draggable = true;
        bar.title = 'Drag onto another pane to swap';
        bar.addEventListener('dragstart', (e) => { e.dataTransfer.setData(DRAG_PANE, String(paneIndex)); e.dataTransfer.effectAllowed = 'move'; pane.classList.add('dragging'); });
        bar.addEventListener('dragend', () => pane.classList.remove('dragging'));
        const grip = document.createElement('span'); grip.className = 'grip'; grip.textContent = '\u22ee\u22ee';
        const lbl = document.createElement('span'); lbl.className = 'label'; lbl.textContent = `Pane ${paneIndex + 1}`;
        const sel = document.createElement('select');
        sel.setAttribute('aria-label', `Agent in pane ${paneIndex + 1}`);
        sel.innerHTML = `<option value="">- pick an agent -</option>` + allAgents().map((a) => `<option value="${esc(a.name)}" ${a.name === name ? 'selected' : ''}>${esc(a.name)}</option>`).join('');
        sel.addEventListener('change', () => { state.paneAgents = Layout.assignPane(state.paneAgents, paneIndex, sel.value || null, state.mode); persistSplit(); renderPanes(); if (sel.value) select(sel.value, { focus: true }); });
        const sp = document.createElement('span'); sp.className = 'spacer';
        const fb = document.createElement('button'); fb.type = 'button'; fb.className = 'pane-focus'; fb.dataset.act = 'focus';
        fb.textContent = focusOn ? 'Back to grid' : 'Focus'; fb.title = focusOn ? 'Show all panes again (Ctrl+Shift+F)' : 'Maximize this pane (Ctrl+Shift+F)';
        fb.addEventListener('click', (e) => { e.stopPropagation(); toggleFocus(name); });
        bar.append(grip, lbl, sel, sp, fb);
        pane.appendChild(bar);
        pane.addEventListener('dragover', (e) => { if (hasDrag(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; pane.classList.add('drop'); } });
        pane.addEventListener('dragleave', () => pane.classList.remove('drop'));
        pane.addEventListener('drop', (e) => {
          e.preventDefault(); pane.classList.remove('drop');
          const from = e.dataTransfer.getData(DRAG_PANE); const agentName = e.dataTransfer.getData(DRAG_AGENT);
          if (from !== '') state.paneAgents = Layout.swapPanes(state.paneAgents, Number(from), paneIndex);
          else if (agentName) state.paneAgents = Layout.assignPane(state.paneAgents, paneIndex, agentName, state.mode);
          else return;
          persistSplit(); renderPanes();
        });
      }
      const agent = state.agents.find((a) => a.name === name);
      const pagent = state.pipeline.find((a) => a.name === name);
      if (agent) pane.appendChild(ensureTerm(agent).wrap);
      else if (pagent) { pane.appendChild(ensureAct(pagent).wrap); renderActivity(name); refreshActivity(name); }
      else { const e = document.createElement('div'); e.className = 'empty'; e.textContent = state.mode === 1 ? 'Pick an agent on the left' : 'Choose an agent for this pane (or drag one from the list)'; pane.appendChild(e); }
      panes.appendChild(pane);
    });
    $('#btn-focus').setAttribute('aria-pressed', focusOn ? 'true' : 'false');
    $('#btn-focus').disabled = state.mode === 1;
    requestAnimationFrame(() => { fitVisible(); setTimeout(fitVisible, 120); });
    renderSidebar();
  }

  function setMode(mode) {
    state.mode = Layout.normalizeMode(mode);
    if (state.mode === 1) state.focus = false;
    for (const b of document.querySelectorAll('.view-modes button[data-mode]')) b.classList.toggle('active', Number(b.dataset.mode) === state.mode);
    // Fill empty panes with the selected agent, then the next agents in order.
    if (state.mode > 1) state.paneAgents = Layout.fillPanes(state.paneAgents, state.mode, state.selected, allAgents().map((a) => a.name));
    persistSplit();
    renderPanes();
  }
  /** Focus: show one pane full size while the grid layout is kept; toggling again brings the grid back. */
  function toggleFocus(name) {
    if (state.mode === 1) return;
    state.focus = !state.focus;
    if (state.focus && name) {
      state.selected = name; state.notify[name] = null; updateSendbar();
      // Focusing an agent that is not in the grid puts it into pane 1, so "Back to grid" still shows it.
      if (!state.paneAgents.slice(0, state.mode).includes(name)) state.paneAgents = Layout.assignPane(state.paneAgents, 0, name, state.mode);
    }
    persistSplit();
    renderPanes();
    const t = terms.get(state.selected); if (t) t.term.focus();
  }
  /** Ctrl+<n>: jump to the agent in pane n (and leave focus mode so the grid is visible). */
  function focusPane(index) {
    if (state.mode === 1 || index >= state.mode) return;
    const name = state.paneAgents[index];
    if (!name) return;
    if (state.focus) { state.focus = false; persistSplit(); }
    select(name, { focus: true });
  }
  function persistSplit() { api.setSettings({ split: splitState() }); }

  function select(name, { focus = true } = {}) {
    if (!name) return;
    state.selected = name;
    state.notify[name] = null;
    if (state.mode > 1 && !state.paneAgents.slice(0, state.mode).includes(name)) {
      // In split view, selecting from the sidebar swaps it into the first pane.
      state.paneAgents = Layout.assignPane(state.paneAgents, 0, name, state.mode); persistSplit();
    }
    updateSendbar();
    // Already on screen: only move the focus ring. Re-laying out the panes here would detach the
    // button under the mouse between mousedown and mouseup, and the browser then drops the click.
    const wrapOf = (n) => (terms.get(n) || acts.get(n) || {}).wrap;
    const w = wrapOf(name);
    if (state.view === 'terminals' && w && !w.closest('#parking')) {
      for (const p of document.querySelectorAll('#panes .pane')) p.classList.toggle('focused', p.contains(w));
      renderSidebar();
    } else renderPanes();
    if (focus) { const t = terms.get(name); if (t) t.term.focus(); }
  }

  function updateSendbar() {
    const name = state.selected;
    const ro = !!name && isPipeline(name);
    $('#send-input').disabled = ro;
    $('#btn-send').disabled = ro;
    $('#send-input').placeholder = ro ? 'Read-only activity view: pipeline agents are not driven from here' : 'Type a message for the selected agent and press Enter';
    $('#send-target').textContent = name ? (ro ? `${name} (read-only)` : `Send to ${name}`) : 'Send to -';
  }

  // ---------- pipeline activity panes (read-only) ----------
  const provClass = (p) => String(p).toLowerCase().replace(/[^a-z]/g, '');
  function ensureAct(agent) {
    if (acts.has(agent.name)) return acts.get(agent.name);
    const wrap = document.createElement('div');
    wrap.className = 'term-wrap act-wrap';
    wrap.innerHTML = `
      <div class="term-head">
        <span class="dot"></span><span class="title"></span><span class="prov"></span><span class="model-tag label"></span><span class="status label"></span><span class="gemini-badge label"></span>
        <span class="spacer"></span><span class="label">read-only activity</span>
      </div>
      <div class="act-body"></div>`;
    $('.title', wrap).textContent = agent.name;
    $('.prov', wrap).textContent = agent.provider;
    $('.prov', wrap).classList.add(provClass(agent.provider));
    $('.model-tag', wrap).textContent = `${agent.model} · ${agent.group}${agent.title ? ' · ' + agent.title : ''}`;
    const badge = $('.gemini-badge', wrap); badge.textContent = /gemini/i.test(agent.provider || '') ? geminiUsage.label : ''; badge.hidden = !/gemini/i.test(agent.provider || '');
    wrap.addEventListener('mousedown', (e) => { if (!e.target.closest('button, select')) select(agent.name, { focus: false }); });
    const e = { wrap, dot: $('.dot', wrap), status: $('.status', wrap), body: $('.act-body', wrap) };
    $('#parking').appendChild(wrap);
    acts.set(agent.name, e);
    return e;
  }

  const section = (title, inner) => `<section><h3>${esc(title)}</h3>${inner}</section>`;
  const pre = (t, cls = '') => `<pre class="${cls}">${esc(t)}</pre>`;
  const shortTime = (s) => String(s || '').replace('T', ' ').replace(/\.\d+Z$/, 'Z');
  const baseName = (f, n) => String(f).split(/[\\/]/).slice(-n).join('/');

  function renderActivity(name) {
    const e = acts.get(name); const d = state.activity[name]; if (!e) return;
    const ps = pstatusOf(name);
    e.dot.className = `dot ${ps}`;
    e.status.textContent = PSTATUS_TEXT[ps];
    if (!d) { e.body.innerHTML = '<p class="label">Loading...</p>'; return; }
    if (!d.ok) { e.body.innerHTML = `<p class="label">${esc(d.error || 'unavailable')}</p>`; return; }
    let h = '';
    const rows = d.tasks.map((t) => `<tr class="${t.id === d.selectedTask ? 'sel' : ''}" data-task="${esc(t.id)}"><td>${esc(t.id)}</td><td class="st ${esc(t.state)}">${esc(t.state)}</td><td>P${esc(t.priority)}</td><td>${esc(t.title)}</td></tr>`).join('');
    h += section('Crew tasks (current and recent)', rows ? `<table class="tasks">${rows}</table>` : '<p class="label">No crew tasks assigned.</p>');
    if (d.show) {
      h += section(`Task ${d.show.id}: ${d.show.state}${d.show.attempt ? ` (attempt ${d.show.attempt})` : ''}`,
        `<p class="label">${esc(d.show.title || '')}</p>${d.show.last_note ? `<p><b>last note:</b> ${esc(d.show.last_note)}</p>` : ''}${pre((d.show.events || []).join('\n'))}`);
    }
    if (d.hub && d.hub.length) h += section('Hub activity', pre(d.hub.map((x) => `${shortTime(x.at)}  ${x.state}  ${x.activity || ''}`).join('\n')));
    if (d.status) h += section('Hub status', pre(`${d.status.status || ''}  ${d.status.activity || ''}  (${shortTime(d.status.updated_at)})`));
    for (const r of d.runLogs || []) h += section(`Live: ${r.label} (last ${Math.max(1, Math.round(r.text.length / 1024))} KB, refreshes every 5 s)`, pre(r.text, 'tail'));
    if (d.loop) h += section(`loop.log: ${d.loop.keywords.join(', ')}`, d.loop.lines.length ? pre(d.loop.lines.join('\n'), 'tail') : `<p class="label">${d.loop.missing ? 'loop.log not readable.' : 'No matching lines in the last 64 KB.'}</p>`);
    if (d.research) h += section(`Latest research: ${baseName(d.research.file, 2)} (${new Date(d.research.mtime).toLocaleString()})`, pre(d.research.text, 'tail'));
    if (d.budget) h += section(`Budget: ${baseName(d.budget.file, 1)}`, pre(d.budget.text));
    if (!rows && !(d.hub && d.hub.length) && !d.status && !d.loop && !d.research) h += '<p class="label">No activity sources for this agent (deterministic code with no log of its own).</p>';
    const stick = [...e.body.querySelectorAll('pre.tail')].map((p) => p.scrollTop >= p.scrollHeight - p.clientHeight - 8);
    const top = e.body.scrollTop;
    e.body.innerHTML = h;
    e.body.scrollTop = top;
    [...e.body.querySelectorAll('pre.tail')].forEach((p, i) => { if (stick[i] !== false) p.scrollTop = p.scrollHeight; });
    for (const tr of e.body.querySelectorAll('tr[data-task]')) tr.addEventListener('click', () => { state.taskSel[name] = tr.dataset.task; refreshActivity(name); });
  }

  async function refreshActivity(name) {
    if (!isPipeline(name)) return;
    try {
      state.activity[name] = await api.getActivity(name, state.taskSel[name] || '');
      renderActivity(name);
    } catch { /* keep the last render */ }
  }
  // Only visible pipeline panes are polled (every 5 s); the sidebar uses the 30 s hub refresh.
  setInterval(() => { for (const n of visibleAgents()) if (n && isPipeline(n)) refreshActivity(n); }, 5000);

  // ---------- sidebar ----------
  function buildSidebar() {
    const side = $('#sidebar');
    side.innerHTML = '';
    sidebarRows.clear();
    for (const g of groupList()) {
      const members = allAgents().filter((a) => deptGroup(a) === g);
      if (!members.length) continue;
      const h = document.createElement('div');
      h.className = 'group-head'; h.dataset.group = g;
      h.innerHTML = `<button class="dept-toggle" type="button" aria-expanded="${!state.collapsed.has(g)}"><span class="gname"></span> <span>(${members.length})</span></button>`;
      $('.gname', h).textContent = g;
      $('.dept-toggle', h).addEventListener('click', () => { state.collapsed.has(g) ? state.collapsed.delete(g) : state.collapsed.add(g); buildSidebar(); applyAgentFilter(); });
      side.appendChild(h);
      for (const a of members) {
        const row = document.createElement('div');
        row.className = 'agent'; row.dataset.group = g; row.style.setProperty('--agent-color', a.color || '#7aa2f7');
        row.tabIndex = 0; row.setAttribute('role', 'button');
        row.draggable = true; row.addEventListener('dragstart', (e) => { e.dataTransfer.setData(DRAG_AGENT, a.name); e.dataTransfer.effectAllowed = 'move'; });
        row.innerHTML = `<span class="dot"></span><span class="name"><span></span><span class="badge"></span></span><span class="tags"><span class="prov"></span><button type="button" class="model" tabindex="-1"></button></span><span class="sub"></span><span class="said"></span>`;
        row.addEventListener('click', (e) => { if (e.target.closest('.model')) { e.stopPropagation(); if (a.kind !== 'pipeline') openModelPicker(a.name); return; } onAgentClick(a.name); });
        row.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onAgentClick(a.name); } });
        sidebarRows.set(a.name, row);
        $('.name > span', row).textContent = a.name;
        const pv = $('.prov', row); pv.textContent = a.provider; pv.classList.add(provClass(a.provider));
        const mc = $('.model', row); mc.textContent = a.model; mc.dataset.model = a.model; mc.title = a.kind === 'pipeline' ? `Model: ${a.model}` : `Model: ${a.model} (click to switch)`;
        if (a.model) mc.classList.add(String(a.model).toLowerCase()); // classList.add('') throws and would abort boot
        side.appendChild(row);
      }
      for (const row of side.querySelectorAll(`.agent[data-group="${g}"]`)) row.hidden = state.collapsed.has(g);
    }
  }

  function renderSidebar() {
    const vis = new Set(visibleAgents());
    let waiting = 0, working = 0, running = 0, limited = 0, crashed = 0, pActive = 0, pBlocked = 0;
    const attention = [];
    for (const a of allAgents()) {
      const row = sidebarRows.get(a.name);
      if (!row) continue;
      const pipe = a.kind === 'pipeline';
      const st = pipe ? pstatusOf(a.name) : termStatus(a.name);
      if (pipe) { if (st === 'running') pActive++; if (st === 'blocked') pBlocked++; }
      else {
        if (st === 'waiting') { waiting++; attention.push({ name: a.name, kind: 'waiting', label: 'needs you' }); }
        if (st === 'limited') { limited++; attention.push({ name: a.name, kind: 'limited', label: 'limit hit' }); }
        if (st === 'crashed') { crashed++; attention.push({ name: a.name, kind: 'crashed', label: `exited ${(state.statuses[a.name] || {}).exitCode}` }); }
        if (st === 'working') working++;
        if (st !== 'stopped' && st !== 'crashed') running++;
      }
      $('.dot', row).className = `dot ${st}`;
      row.style.setProperty('--agent-color', a.color || '#7aa2f7');
      const mc = $('.model', row); mc.textContent = a.model; mc.dataset.model = a.model; mc.className = `model ${String(a.model).toLowerCase()}`;
      // A model chip that only repeats the provider badge ("Code" / "code") is noise.
      mc.hidden = !a.model || String(a.model).toLowerCase() === String(a.provider).toLowerCase();
      $('.prov', row).textContent = a.provider; $('.prov', row).className = `prov ${provClass(a.provider)}`;
      row.classList.toggle('selected', a.name === state.selected);
      row.classList.toggle('visible', vis.has(a.name));
      row.setAttribute('aria-pressed', a.name === state.selected ? 'true' : 'false');
      // A terminal agent asking something lights up its row until it is answered, even while on screen.
      const n = !pipe && st === 'waiting' ? 'waiting' : state.notify[a.name];
      row.classList.toggle('attention', !pipe && st === 'waiting');
      row.classList.toggle('trouble', !pipe && (st === 'limited' || st === 'crashed'));
      row.classList.toggle('notify', !!n);
      const badge = $('.badge', row);
      badge.textContent = n === 'waiting' ? 'needs you 1' : n === 'done' ? 'unread 1' : '';
      badge.classList.toggle('done', n === 'done');
      const info = state.tasks[a.name] || {};
      const sub = $('.sub', row);
      const uptime = !pipe && st !== 'stopped' && st !== 'crashed' && state.startedAt[a.name] ? `<span class="uptime"> | ${formatUptime(Date.now() - state.startedAt[a.name])}</span>` : '';
      const stText = pipe ? PSTATUS_TEXT[st] : statusText(a.name);
      if (info.task) {
        sub.innerHTML = `<span class="state ${esc(info.task.state)}">${esc(info.task.state)}</span> P${esc(info.task.priority)} ${esc(info.task.title)}${uptime}`;
        sub.title = `${info.task.id} ${info.task.state} P${info.task.priority} [${info.task.project}] ${info.task.title}`;
      } else if (info.activity) {
        sub.innerHTML = `${esc(info.activity.state)}: ${esc(info.activity.activity)}${uptime}`; sub.title = sub.textContent;
      } else { sub.innerHTML = pipe ? `${esc(stText)} | ${esc(a.title || String(a.department || '').toLowerCase())}` : `${esc(stText)}${uptime}`; sub.title = pipe ? a.title : ''; }
      row.setAttribute('aria-label', `${a.name}, ${stText}`);
    }
    renderSaid();
    renderAttention(attention);
    const parts = [`${running} running`, `${working} working`, `${waiting} waiting`];
    if (limited) parts.push(`${limited} limit`); if (crashed) parts.push(`${crashed} exited`);
    $('#summary').textContent = parts.join(', ') + (state.pipeline.length ? ` | pipeline: ${pActive} active, ${pBlocked} blocked` : '');
    $('#summary').title = $('#summary').textContent;
    const urgent = waiting + limited + crashed;
    document.title = urgent ? `(${urgent}) Agent Console` : 'Agent Console';
  }
  /** Strip under the top bar: every agent that needs a human, one chip each; click jumps to its terminal. */
  function renderAttention(items) {
    const bar = $('#attention');
    const key = items.map((i) => `${i.name}:${i.kind}:${i.label}`).join('|');
    if (bar.dataset.key === key) return;
    bar.dataset.key = key;
    bar.hidden = !items.length;
    bar.innerHTML = '';
    if (!items.length) return;
    const lbl = document.createElement('span'); lbl.className = 'att-label'; lbl.textContent = 'Needs you:'; bar.appendChild(lbl);
    for (const it of items) {
      const b = document.createElement('button'); b.type = 'button'; b.className = `att ${it.kind}`;
      b.innerHTML = `<span class="who"></span><span class="what"></span>`; $('.who', b).textContent = it.name; $('.what', b).textContent = it.label;
      b.title = `Open ${it.name}`;
      b.addEventListener('click', () => { setView('terminals'); select(it.name); });
      bar.appendChild(b);
    }
  }
  function formatUptime(ms) { const sec = Math.floor(ms / 1000), h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60); return h ? `${h}h ${m}m` : `${m}m ${sec % 60}s`; }
  function applyAgentFilter() { const q = $('#agent-search').value.trim().toLowerCase(); for (const row of sidebarRows.values()) row.hidden = state.collapsed.has(row.dataset.group) || (!!q && !row.textContent.toLowerCase().includes(q)); for (const h of document.querySelectorAll('.group-head')) h.hidden = ![...h.parentElement.querySelectorAll(`.agent[data-group="${h.dataset.group}"]`)].some((r) => !q || r.textContent.toLowerCase().includes(q)); }
  // "last said" line per agent, fed by the Brain event stream.
  function renderSaid() {
    const filt = new Set(window.Brain ? window.Brain.activeAgents() : []);
    for (const a of allAgents()) {
      const row = sidebarRows.get(a.name); if (!row) continue;
      const said = window.Brain && window.Brain.lastSaid(a.name);
      const el = $('.said', row);
      el.textContent = said ? said.text : '';
      el.title = said ? said.text : '';
      el.className = `said lvl-${said ? said.level : 'info'}`;
      row.classList.toggle('brain-filter', filt.has(a.name.toLowerCase()));
    }
  }
  function onAgentClick(name) {
    if (state.view === 'brain') { state.selected = name; updateSendbar(); window.Brain.toggleAgent(name); renderSidebar(); }
    else select(name);
  }
  const VIEWS = ['brain', 'terminals', 'guardian', 'routing'];
  function setView(v) {
    if (!VIEWS.includes(v)) v = 'terminals';
    if (v === 'brain' && !state.plugins.pipelineBrain) v = 'terminals';
    if ((v === 'guardian' || v === 'routing') && !state.plugins.guardian) v = 'terminals';
    state.view = v;
    for (const name of VIEWS) document.body.classList.toggle(`view-${name}`, v === name);
    for (const b of document.querySelectorAll('.view-tabs button')) { b.classList.toggle('active', b.dataset.view === v); b.setAttribute('aria-pressed', b.dataset.view === v ? 'true' : 'false'); }
    window.Brain.show(v === 'brain');
    if (window.GuardianView) window.GuardianView.show(v);
    if (v === 'terminals') { renderPanes(); requestAnimationFrame(() => { fitVisible(); setTimeout(fitVisible, 120); }); }
  }
  // Sidebar can be hidden (phone-sized RDP windows); remembered across launches.
  function setSidebar(hidden, persist = true) {
    document.body.classList.toggle('sidebar-hidden', hidden);
    $('#btn-sidebar').setAttribute('aria-pressed', hidden ? 'false' : 'true');
    $('#btn-sidebar').title = hidden ? 'Show the agent list (Ctrl+B)' : 'Hide the agent list (Ctrl+B)';
    if (persist) api.setSettings({ sidebarHidden: hidden });
    requestAnimationFrame(() => { fitVisible(); setTimeout(fitVisible, 120); });
  }
  $('#btn-sidebar').addEventListener('click', () => setSidebar(!document.body.classList.contains('sidebar-hidden')));
  window.addEventListener('keydown', (e) => { if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'b') { e.preventDefault(); setSidebar(!document.body.classList.contains('sidebar-hidden')); } });
  for (const b of document.querySelectorAll('.view-tabs button')) b.addEventListener('click', () => setView(b.dataset.view));
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // ---------- events from main ----------
  api.onData((name, data) => { const t = terms.get(name); if (t) t.term.write(data); });
  api.onStatus((name, status, meta) => {
    const prev = (state.statuses[name] && state.statuses[name].status) || 'stopped';
    if (prev === 'stopped' && status !== 'stopped') state.startedAt[name] = Date.now();
    if (status === 'stopped') delete state.startedAt[name];
    const m = meta || {};
    state.statuses[name] = { status, pid: m.pid, exitCode: status === 'stopped' ? m.exitCode : null, exitedAt: status === 'stopped' ? m.exitedAt : null, requested: !!m.requested, crashLoop: m.crashLoop || null };
    const hidden = !visibleAgents().includes(name);
    if (status === 'waiting' && hidden) state.notify[name] = 'waiting';
    else if (status === 'idle' && prev === 'working' && hidden && !state.notify[name]) state.notify[name] = 'done';
    if (status === 'limited' && prev !== 'limited') toast(`${name}: the provider reported a usage limit, quota or login problem. Open the terminal to see the message.`, 'warn');
    if (status === 'stopped') {
      const t = terms.get(name);
      const crashed = m.exitCode != null && m.exitCode !== 0 && !m.requested;
      if (t) t.term.writeln(`\r\n\x1b[${crashed ? '31' : '90'}m[console] ${name} exited${m.exitCode != null ? ` (code ${m.exitCode})` : ''}${crashed ? ' unexpectedly' : ''}. Start or Resume to run again.\x1b[0m`);
      if (crashed && hidden) toast(`${name} exited unexpectedly (code ${m.exitCode}).`);
      if (crashed && m.crashLoop && m.crashLoop.inLoop) toast(`${name} is crash-looping (${m.crashLoop.count} exits in 10 min). Automatic starts are paused for ${m.crashLoop.backoffMin} min; check its folder and CLI before starting it again.`, 'warn');
      state.notify[name] = null;
    }
    renderTermHead(name);
    renderSidebar();
  });
  setInterval(() => renderSidebar(), 15000);
  api.onError((m) => toast(`Main process error: ${m} (logged to main.log in the app data folder)`));
  api.onTasks((tasks) => { state.tasks = tasks || {}; renderSidebar(); for (const n of visibleAgents()) if (n && isPipeline(n)) renderActivity(n); });

  // ---------- global controls ----------
  $('#btn-start-all').addEventListener('click', async () => {
    const notRunning = state.agents.filter((a) => !state.statuses[a.name] || state.statuses[a.name].status === 'stopped');
    if (!notRunning.length) { toast('Every agent is already running.', 'info'); return; }
    if (!confirm(`Start ${notRunning.length} agent sessions (uses tokens once they are asked to work)?`)) return;
    const t = terms.get(state.selected);
    await api.startAll(t ? { cols: t.term.cols, rows: t.term.rows } : {});
  });
  $('#btn-stop-all').addEventListener('click', async () => {
    const leadAgent = state.agents.find((a) => a.group === 'Lead');
    const isLead = (n) => !!leadAgent && n === leadAgent.name;
    const run = state.agents.filter((x) => state.statuses[x.name] && state.statuses[x.name].status !== 'stopped');
    if (!run.length) { toast('No agent is running.', 'info'); return; }
    if (!run.length) return;
    const lead = run.some((x) => isLead(x.name));
    if (!confirm(lead ? `Stop every running agent EXCEPT the lead (${leadAgent.name})?` : 'Stop every running agent?')) return;
    await Promise.all(run.filter((x) => !isLead(x.name)).map((x) => api.stop(x.name)));
    if (lead && confirm(`Also stop the lead ${leadAgent.name} session? It runs the whole pipeline.`)) await api.stop(leadAgent.name);
  });
  $('#btn-restart-all').addEventListener('click', async () => {
    const leadAgent = state.agents.find((a) => a.group === 'Lead');
    const running = state.agents.filter((a) => a !== leadAgent && state.statuses[a.name] && state.statuses[a.name].status !== 'stopped');
    if (!running.length) { toast('No agent to restart.', 'info'); return; }
    const choice = $('#restart-choice'); choice.showModal();
    const action = await new Promise((resolve) => {
      const done = (value) => { choice.close(); resolve(value); };
      $('#restart-cancel').onclick = () => done('cancel'); $('#restart-now').onclick = () => done('now'); $('#restart-save').onclick = () => done('save');
      choice.addEventListener('cancel', () => resolve('cancel'), { once: true });
    });
    if (action === 'cancel') return;
    if (action === 'save') { const names = await api.saveAll(); toast(`Save requested from ${names.length} agents`); await new Promise((r) => setTimeout(r, 60000)); }
    for (const a of running) { const t = terms.get(a.name); if (t) t.term.clear(); const r = await api.restart(a.name, t ? { cols: t.term.cols, rows: t.term.rows } : {}); if (r && r.ok === false) toast(`${a.name}: ${r.error}`); }
  });
  $('#btn-save-all').addEventListener('click', async () => { const names = await api.saveAll(); toast(`Save requested from ${names.length} agents`); });
  $('#agent-search').addEventListener('input', applyAgentFilter);
  $('#btn-shortcuts').addEventListener('click', () => $('#shortcuts').showModal());
  $('#shortcuts-close').addEventListener('click', () => $('#shortcuts').close());
  window.addEventListener('keydown', (e) => { if (e.ctrlKey && e.key.toLowerCase() === 'k') { e.preventDefault(); $('#agent-search').focus(); $('#agent-search').select(); } });
  for (const b of document.querySelectorAll('.view-modes button[data-mode]')) b.addEventListener('click', () => setMode(Number(b.dataset.mode)));
  $('#btn-focus').addEventListener('click', () => toggleFocus(state.selected));
  $('#btn-hub').addEventListener('click', async () => { state.tasks = await api.refreshHub(); renderSidebar(); });
  $('#sendbar').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = $('#send-input');
    const text = input.value;
    if (!state.selected || !text.trim()) return;
    if (isPipeline(state.selected)) return;
    const st = state.statuses[state.selected];
    if (!st || st.status === 'stopped') { terms.get(state.selected).term.writeln('\r\n\x1b[33m[console] agent is not running; press Start first.\x1b[0m'); return; }
    await api.send(state.selected, text);
    input.value = '';
    terms.get(state.selected).term.focus();
  });
  window.addEventListener('resize', () => fitVisible());
  window.addEventListener('keydown', (e) => {
    if (e.ctrlKey && !e.shiftKey && e.key === 'Tab') { e.preventDefault(); cycle(1); }
    if (e.ctrlKey && e.shiftKey && e.key === 'Tab') { e.preventDefault(); cycle(-1); }
    if (e.ctrlKey && e.key === 'l' && e.altKey) { e.preventDefault(); $('#send-input').focus(); }
    const sc = Layout.shortcutFor(e);
    if (sc && state.view === 'terminals') {
      e.preventDefault();
      if (sc.type === 'mode') setMode(sc.mode);
      else if (sc.type === 'pane') focusPane(sc.index);
      else if (sc.type === 'focus') toggleFocus(state.selected);
    }
  });
  function cycle(d) {
    const names = [...sidebarRows].filter(([, row]) => !row.hidden).map(([n]) => n); if (!names.length) return;
    const i = Math.max(0, names.indexOf(state.selected));
    select(names[(i + d + names.length) % names.length]);
  }

  // ---------- settings dialog ----------
  const dlg = $('#settings');
  $('#btn-settings').addEventListener('click', async () => {
    state.settings = await api.getSettings();
    const list = $('#autostart-list'); list.innerHTML = '';
    for (const a of state.agents) {
      const l = document.createElement('label'); l.className = 'row';
      const cb = document.createElement('input'); cb.type = 'checkbox'; cb.value = a.name;
      cb.checked = state.settings.autoStart.includes(a.name) || (state.settings.autoStartAll !== false && a.group !== 'Lead');
      l.append(cb, ` ${a.name}`);
      list.appendChild(l);
    }
    $('#btn-manage-agents').onclick = () => { dlg.close('cancel'); if (window.AgentSetup) window.AgentSetup.open(); };
    $('#opt-continue').checked = !!state.settings.continueOnAutoStart;
    dlg.returnValue = '';
    window.Appearance.open();
    dlg.showModal();
  });
  $('#btn-reload-config').addEventListener('click', async () => { const payload = await api.reloadAgents(); await refreshAgents(); toast(`Loaded ${payload.agents.length} agents`); });
  dlg.addEventListener('close', async () => {
    if (dlg.returnValue !== 'save') { window.Appearance.revert(); return; } // cancel/Esc: drop the live preview
    const autoStart = [...$('#autostart-list').querySelectorAll('input:checked')].map((i) => i.value);
    const appearance = window.Appearance.draft();
    const autoStartAll = state.agents.filter((a) => a.group !== 'Lead').every((a) => autoStart.includes(a.name)); // unticking one turns 'all' off
    state.settings = await api.setSettings({ autoStart, autoStartAll, continueOnAutoStart: $('#opt-continue').checked, appearance });
    window.Appearance.commit(state.settings.appearance);
    fitVisible();
  });
  $('#btn-theme-export').addEventListener('click', () => { const d = window.Appearance.draft(); const blob = new Blob([JSON.stringify({ name: d.preset, ...d, colors: Theme.resolveColors(d.preset, d.colors) }, null, 2)], { type: 'application/json' }); const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'agent-console-theme.json'; a.click(); URL.revokeObjectURL(a.href); });
  $('#btn-theme-import').addEventListener('click', () => $('#theme-file').click());
  $('#theme-file').addEventListener('change', async (e) => { try { const file = e.target.files[0]; if (!file || file.size > 65536) throw new Error('theme file missing or over 64 KB'); const raw = JSON.parse(await file.text()); const a = Theme.sanitizeAppearance(raw); if (!raw || !raw.colors || typeof raw.colors !== 'object') throw new Error('Theme JSON must include a color map'); window.Appearance.importDraft(a); toast('Theme imported; Save to keep it'); } catch (err) { toast(`Theme import failed: ${err.message}`); } e.target.value = ''; });

  window.addEventListener('error', (e) => toast(`UI error: ${e.message}`));
  window.addEventListener('unhandledrejection', (e) => toast(`UI error: ${(e.reason && e.reason.message) || e.reason}`));
  if (location.search.includes('selftest=1')) {
    window.__ac = {
      select: (n) => select(n, { focus: false }),
      brain: () => window.Brain,
      setView, setMode, toggleFocus, focusPane,
      layout: () => ({ ...splitState(), visible: visibleAgents(), panes: document.querySelectorAll('#panes .pane').length, termSizes: [...document.querySelectorAll('#panes .term-wrap')].map((w) => ({ agent: w.dataset.agent, cols: terms.get(w.dataset.agent).term.cols, rows: terms.get(w.dataset.agent).term.rows })) }),
      guardian: () => (window.GuardianView ? window.GuardianView.snapshot() : null),
      report: (n) => {
        const t = terms.get(n); const b = t.term.buffer.active; let text = '';
        for (let i = 0; i < b.length; i++) { const l = b.getLine(i); if (l) text += l.translateToString(true) + '\n'; }
        text = text.trim();
        return { bufferChars: text.length, sample: text.slice(0, 900), status: (state.statuses[n] || {}).status || 'stopped',
          visibleHost: !t.wrap.closest('#parking') && t.host.clientWidth > 30, cols: t.term.cols, rows: t.term.rows };
      },
    };
  }

  // ---------- boot ----------
  const palette = Object.keys(Theme.PRESETS.midnight.colors).filter((k) => /^chip/.test(k));
  function adoptAgents({ agents, pipeline, statuses, tasks, providers, plugins }) {
    state.agents = agents.map((a, i) => ({ ...a, color: a.color || Theme.PRESETS.midnight.colors[palette[i % palette.length]] }));
    state.pipeline = (pipeline || []).map((a, i) => ({ ...a, color: a.color || Theme.PRESETS.midnight.colors[palette[(i + agents.length) % palette.length]] }));
    state.statuses = statuses || {}; state.tasks = tasks || {}; state.providers = providers || []; state.plugins = plugins || {};
    for (const a of state.agents) { const s = state.statuses[a.name]; if (s && s.status !== 'stopped') state.startedAt[a.name] = s.startedAt ? Date.parse(s.startedAt) || Date.now() : Date.now(); }
    document.body.classList.toggle('no-brain', !state.plugins.pipelineBrain);
    document.body.classList.toggle('no-hub', !(state.plugins.crewBoard || state.plugins.hubActivity));
    document.body.classList.toggle('no-guardian', !state.plugins.guardian);
    document.body.classList.toggle('no-tabs', !state.plugins.pipelineBrain && !state.plugins.guardian);
  }
  /** Agents added/removed in Manage agents: rebuild in place (running terminals keep their scrollback; no reload). */
  async function refreshAgents() {
    const payload = await api.listAgents();
    adoptAgents(payload);
    const keep = new Set(state.agents.map((a) => a.name));
    for (const [name, t] of [...terms]) if (!keep.has(name)) { try { t.term.dispose(); } catch { /* ignore */ } t.wrap.remove(); terms.delete(name); }
    const keepP = new Set(state.pipeline.map((a) => a.name));
    for (const [name, e] of [...acts]) if (!keepP.has(name)) { e.wrap.remove(); acts.delete(name); }
    for (const a of state.agents) { const t = ensureTerm(a); populateModelSelect(t.modelSelect, a.model); }
    state.paneAgents = Layout.pruneAgents(state.paneAgents, [...keep, ...keepP]);
    populateForwardTargets();
    if (!state.selected || !(keep.has(state.selected) || keepP.has(state.selected))) state.selected = (state.agents[0] && state.agents[0].name) || null;
    buildSidebar(); applyAgentFilter(); updateSendbar(); renderPanes(); renderSidebar();
    for (const a of state.agents) renderTermHead(a.name);
  }
  window.AgentConsoleUI = { refreshAgents, toast };
  api.onAgentsUpdated(() => refreshAgents());
  async function refreshUsage() {
    try {
      geminiUsage = await api.getUsage();
      $('#usage-strip').textContent = `Claude: n/a · Codex: n/a · ${geminiUsage.label}`;
      for (const a of state.pipeline) if (/gemini/i.test(a.provider || '')) { const e = acts.get(a.name); if (e) { const badge = $('.gemini-badge', e.wrap); badge.textContent = geminiUsage.label; badge.hidden = false; } }
    } catch { $('#usage-strip').textContent = 'Claude: n/a · Codex: n/a · Gemini: n/a'; }
  }
  setInterval(refreshUsage, 30000);

  (async () => {
    const [payload, settings] = await Promise.all([api.listAgents(), api.getSettings()]);
    adoptAgents(payload); state.settings = settings;
    await refreshUsage();
    window.Appearance.load(settings.appearance);
    for (const a of state.agents) ensureTerm(a);
    const split = Layout.normalizeSplit(settings.split);
    state.paneAgents = Layout.pruneAgents(split.agents, allAgents().map((a) => a.name)); state.focus = split.focus; // another profile's agents never leak into this grid
    state.selected = (state.agents[0] && state.agents[0].name) || null;
    buildSidebar();
    updateSendbar();
    setSidebar(!!settings.sidebarHidden, false);
    setMode(split.mode);
    if (window.GuardianView) window.GuardianView.init({});
    window.Brain.init({
      onSaid: renderSaid,
      onFilter: () => renderSaid(),
      openTerminal: (lc) => { const a = allAgents().find((x) => x.name.toLowerCase() === lc); setView('terminals'); if (a) select(a.name); },
    });
    setView(state.plugins.pipelineBrain ? 'brain' : 'terminals');
    renderSidebar();
    for (const a of state.agents) renderTermHead(a.name);
  })();
})();
