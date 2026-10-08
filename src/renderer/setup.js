'use strict';
// First-run setup and the "Manage agents" screen (same card). Adds/removes agents through the narrow
// setup IPC; the console then refreshes its agent list in place, so running terminals keep their output.
(() => {
  const api = window.agentConsole;
  const $ = (s, r = document) => r.querySelector(s);
  const screen = $('#first-run');
  const form = $('#agent-form');
  let providers = [];
  let manageMode = false;

  const ui = () => window.AgentConsoleUI || { refreshAgents: () => location.reload(), toast: (m) => alert(m) };
  function showError(msg) { $('#setup-error').textContent = msg || ''; }

  function renderCli(cli) {
    const entries = Object.entries(cli || {});
    const box = $('#cli-hints'); box.innerHTML = '';
    if (!entries.length) return;
    for (const [n, ok] of entries) {
      const s = document.createElement('span'); s.className = `cli ${ok ? 'ok' : 'missing'}`;
      s.textContent = `${n}: ${ok ? 'installed' : 'not found on PATH'}`; box.appendChild(s);
    }
    if (!entries.some(([, ok]) => ok)) { const p = document.createElement('p'); p.className = 'setup-warn'; p.textContent = 'No provider CLI was found. Install Claude Code, Codex or Gemini CLI first, or set "exe" in the config file after adding the agent.'; box.appendChild(p); }
  }
  function renderModels() {
    const provider = form.elements.provider.value;
    const p = providers.find((x) => x.id === provider);
    $('#model-ids').innerHTML = '';
    for (const m of (p && p.models) || []) { const o = document.createElement('option'); o.value = m.id; o.label = m.label; $('#model-ids').appendChild(o); }
    form.elements.model.placeholder = p && p.models.length ? `optional: ${p.models.map((m) => m.id).slice(0, 3).join(', ')}...` : 'optional: model id';
  }
  function renderAgents(agents) {
    const box = $('#setup-agents'); box.innerHTML = '';
    if (!agents.length) return;
    const h = document.createElement('h2'); h.textContent = `Configured agents (${agents.length})`; box.appendChild(h);
    const list = document.createElement('ul'); list.className = 'setup-list';
    for (const a of agents) {
      const li = document.createElement('li');
      li.innerHTML = '<span class="sw"></span><b class="nm"></b><span class="meta"></span><button type="button" class="rm">Remove</button>';
      $('.sw', li).style.background = a.color || '#6ea8fe'; $('.nm', li).textContent = a.name;
      $('.meta', li).textContent = `${a.provider}${a.model ? ' / ' + a.model : ''} - ${a.cwd}`;
      $('.rm', li).addEventListener('click', async () => {
        if (!confirm(`Remove ${a.name} from the console? Its folder is not touched${a.name ? '' : ''}. A running session will be stopped.`)) return;
        const r = await api.removeAgent(a.name);
        if (!r || r.ok === false) { showError((r && r.error) || 'remove failed'); return; }
        showError(''); await refresh(); await ui().refreshAgents();
      });
      list.appendChild(li);
    }
    box.appendChild(list);
  }
  async function refresh(detect = false) {
    const s = await api.setupState({ detect });
    providers = s.providers || [];
    if (s.cli && Object.keys(s.cli).length) renderCli(s.cli);
    renderModels(); renderAgents(s.agents || []);
    $('#setup-config-path').textContent = s.configPath || 'config.json';
    return s;
  }
  function open(mode) {
    manageMode = mode === 'manage';
    $('#setup-title').textContent = manageMode ? 'Manage agents' : 'Set up Agent Console';
    $('#setup-intro').textContent = manageMode ? 'Add agents below or remove ones you no longer need. Changes apply at once; running sessions are only stopped when removed.'
      : 'Add an agent to begin: a name, the project folder it works in, and the CLI it runs. Installed command line tools are detected below.';
    $('#setup-close').hidden = !manageMode;
    showError('');
    screen.hidden = false;
    refresh(true).then(() => form.elements.name.focus());
  }
  function close() { screen.hidden = true; }

  form.elements.provider.addEventListener('change', renderModels);
  $('#setup-browse').addEventListener('click', async () => { const r = await api.pickFolder(); if (r && r.path) form.elements.cwd.value = r.path; });
  $('#setup-close').addEventListener('click', close);
  screen.addEventListener('keydown', (e) => { if (e.key === 'Escape' && manageMode) close(); });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('#setup-add'); btn.disabled = true; showError('');
    try {
      const result = await api.addAgent(Object.fromEntries(new FormData(form).entries()));
      if (!result || result.ok === false) { showError((result && result.error) || 'could not add the agent'); return; }
      form.reset(); renderModels();
      await refresh();
      await ui().refreshAgents();
      if (!manageMode) { manageMode = true; $('#setup-title').textContent = 'Agents'; $('#setup-intro').textContent = 'Add more agents, or close this screen to open the console.'; $('#setup-close').hidden = false; }
      ui().toast(`${result.agents.length} agent${result.agents.length === 1 ? '' : 's'} configured.`, 'info');
    } finally { btn.disabled = false; }
  });

  window.AgentSetup = { open: () => open('manage'), close };
  api.setupState().then((s) => {
    providers = s.providers || [];
    if (!s.configured) open('first-run');
  });
})();
