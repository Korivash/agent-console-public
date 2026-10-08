'use strict';
/* global GuardianShared */
// Guardian tab (24/7 component health + console agents, Wake/auto-wake), Routing tab (owner requests and where
// the lead sent them) and the alert banner. All data arrives from main; this file only renders and sends
// Wake / auto-wake / forward requests for agents the user picks.
(() => {
  const api = window.agentConsole;
  const $ = (s, r = document) => r.querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const S = { snap: null, routing: null, visible: { guardian: false, routing: false }, routingTimer: null, hooks: {} };
  const ageText = (m) => GuardianShared.ageText(m);
  const STATE_LABEL = { off: 'not running', asleep: 'ASLEEP', awake: 'awake', working: 'working', 'needs-you': 'needs you', limited: 'limit hit', 'crash-loop': 'CRASH LOOP' };

  function toast(msg, kind) { if (window.AgentConsoleUI) window.AgentConsoleUI.toast(msg, kind); }

  // ---------- alerts banner ----------
  function renderAlerts() {
    const bar = $('#alerts'); if (!bar) return;
    const alerts = (S.snap && S.snap.alerts) || [];
    const key = alerts.map((a) => `${a.key}:${a.level}:${a.text}`).join('|');
    if (bar.dataset.key === key) return;
    bar.dataset.key = key;
    bar.hidden = !alerts.length;
    bar.innerHTML = alerts.map((a) => `<div class="alert ${esc(a.level)}"><b>${a.level === 'bad' ? 'ALERT' : 'WARNING'}</b> <span>${esc(a.text)}</span></div>`).join('');
    bar.classList.toggle('has-bad', alerts.some((a) => a.level === 'bad'));
    if (S.hooks.onAlerts) S.hooks.onAlerts(alerts);
  }

  // ---------- Guardian tab ----------
  const dot = (st) => `<span class="gdot ${esc(st)}" title="${esc(st)}"></span>`;
  function renderGuardian() {
    const root = $('#guardian'); if (!root || !S.visible.guardian) return;
    const snap = S.snap;
    const head = $('#guardian-head', root); const body = $('#guardian-body', root);
    if (!snap) { head.innerHTML = '<span class="label">Waiting for the first check...</span>'; body.innerHTML = ''; return; }
    const at = Date.parse(snap.at);
    head.innerHTML = `${dot(snap.overall)}<b class="g-overall ${esc(snap.overall)}">${esc(snap.overall.toUpperCase())}</b>
      <span class="label">checked ${esc(ageText(GuardianShared.ageMin(at, Date.now())))}</span>
      ${snap.cpu != null ? `<span class="label">CPU ${esc(snap.cpu)}%</span>` : ''}${snap.diskFreeGb != null ? `<span class="label">disk ${esc(snap.diskFreeGb)} GB free</span>` : ''}
      ${snap.emergency ? '<span class="gtag bad">EMERGENCY</span>' : ''}${snap.kill ? '<span class="gtag bad">KILL</span>' : ''}${snap.testMode ? '<span class="gtag">test profile: auto-wake off</span>' : ''}
      <span class="spacer"></span><span class="label">Output: the configured snapshot file, every minute</span>`;
    let h = '';
    const comps = snap.components || [];
    const rows = comps.map((c) => `<tr class="g-${esc(c.status)}">
        <td>${dot(c.status)}</td><td class="g-label"><b>${esc(c.label)}</b><div class="label">${esc(c.team)} · ${esc(c.type)}</div></td>
        <td class="g-age">${c.age != null ? esc(ageText(c.age)) : ''}</td>
        <td class="g-detail">${esc(c.detail || '')}${renderSub(c)}</td>
        <td class="g-restart">${c.restart ? `<code>${esc(c.restart)}</code><button type="button" class="copy" data-copy="${esc(c.restart.split('   ')[0])}" title="Copy the command">Copy</button>` : ''}</td>
      </tr>`).join('');
    h += `<section><h3>24/7 components <span class="label">(${comps.filter((c) => c.status === 'ok').length}/${comps.length} ok; nothing is restarted automatically)</span></h3>
      <table class="gtable"><thead><tr><th></th><th>Component</th><th>Last heartbeat</th><th>Status</th><th>Restart (shown, never run)</th></tr></thead><tbody>${rows || '<tr><td colspan="5" class="label">No components in config/guardian.json</td></tr>'}</tbody></table></section>`;
    const agents = snap.agents || [];
    const arows = agents.map((a) => `<tr class="g-${esc(a.status)}" data-agent="${esc(a.name)}">
        <td>${dot(a.status)}</td><td class="g-label"><b>${esc(a.name)}</b>${a.lead ? ' <span class="gtag">lead</span>' : ''}<div class="label">${esc(a.group || '')}</div></td>
        <td class="g-state">${esc(STATE_LABEL[a.state] || a.state)}</td>
        <td class="g-age">${a.quietMin != null ? esc(ageText(a.quietMin)) : ''}</td>
        <td class="g-detail">${esc(a.detail)}${a.task ? `<div class="label">task ${esc(a.task)}</div>` : ''}${a.lastWake ? `<div class="label">last nudge ${esc(ageText(GuardianShared.ageMin(a.lastWake, Date.now())))}</div>` : ''}</td>
        <td class="g-actions"><button type="button" data-wake="${esc(a.name)}" ${a.canWake ? '' : 'disabled'} title="Type the nudge line into this agent's terminal">Wake</button>
          <label class="autowake" title="Nudge automatically when asleep (at most once per 30 min)"><input type="checkbox" data-autowake="${esc(a.name)}" ${a.autoWake ? 'checked' : ''}> auto</label></td>
      </tr>`).join('');
    h += `<section><h3>Console agents <span class="label">(asleep = open task but no output for ${esc(snap.asleepMin)} min; nudge: "${esc(snap.wakeMessage)}")</span></h3>
      <table class="gtable"><thead><tr><th></th><th>Agent</th><th>State</th><th>Quiet for</th><th>Detail</th><th>Wake</th></tr></thead><tbody>${arows || '<tr><td colspan="6" class="label">No terminal agents configured</td></tr>'}</tbody></table></section>`;
    const wakes = (snap.wakes || []).slice().reverse();
    if (wakes.length) h += `<section><h3>Nudges sent</h3><pre>${esc(wakes.map((w) => `${w.at}  ${w.name}  ${w.reason}  ${w.ok ? 'sent' : 'FAILED'}`).join('\n'))}</pre></section>`;
    const top = body.scrollTop; body.innerHTML = h; body.scrollTop = top;
    for (const b of body.querySelectorAll('button[data-wake]')) b.addEventListener('click', async () => { b.disabled = true; const r = await api.wakeAgent(b.dataset.wake); toast(r && r.ok ? `${b.dataset.wake}: nudge sent` : `${b.dataset.wake}: ${(r && r.error) || 'wake failed'}`, r && r.ok ? 'info' : 'error'); refresh(); });
    for (const cb of body.querySelectorAll('input[data-autowake]')) cb.addEventListener('change', async () => { const r = await api.setAutoWake(cb.dataset.autowake, cb.checked); if (!r || r.ok === false) { toast(`${cb.dataset.autowake}: ${(r && r.error) || 'could not save'}`); cb.checked = !cb.checked; } else toast(`${cb.dataset.autowake}: auto-wake ${cb.checked ? 'on (max one nudge per 30 min)' : 'off'}`, 'info'); });
    for (const b of body.querySelectorAll('button.copy')) b.addEventListener('click', () => { navigator.clipboard.writeText(b.dataset.copy).then(() => toast('Copied', 'info')); });
  }
  function renderSub(c) {
    const items = c.steps || c.apps || c.tasks || c.items;
    if (!Array.isArray(items) || !items.length) return '';
    const bad = items.filter((i) => i.status && i.status !== 'ok');
    const list = bad.length ? bad : items;
    return `<ul class="gsub">${list.map((i) => `<li class="g-${esc(i.status || 'ok')}">${dot(i.status || 'ok')}${esc(i.step || i.name || i.id || '')} <span class="label">${esc(i.detail || '')}</span></li>`).join('')}</ul>`;
  }
  async function refresh() { try { const s = await api.guardianRefresh(); if (s) { S.snap = s; renderAlerts(); renderGuardian(); } } catch { /* keep last */ } }

  // ---------- Routing tab ----------
  async function loadRouting() {
    if (!S.visible.routing) return;
    try { S.routing = await api.routingSnapshot(); } catch (e) { S.routing = { rows: [], error: String(e && e.message || e) }; }
    renderRouting();
  }
  function renderRouting() {
    const root = $('#routing'); if (!root || !S.visible.routing) return;
    const r = S.routing; const head = $('#routing-head', root); const body = $('#routing-body', root);
    if (!r) { head.innerHTML = '<span class="label">Loading the crew board...</span>'; return; }
    const c = r.counts || {};
    head.innerHTML = `<b>Owner requests</b> <span class="label">${esc(c.open || 0)} open tasks · ${esc(c.instructions || 0)} trading instructions · ${esc(c.forwards || 0)} forwarded this session</span>
      ${r.full ? '' : '<span class="gtag warn">crew store not configured: showing every open task without ages</span>'}${r.error ? `<span class="gtag bad">${esc(r.error)}</span>` : ''}
      <span class="spacer"></span><span class="label">refreshed ${esc(r.at ? ageText(GuardianShared.ageMin(Date.parse(r.at), Date.now())) : '')}</span>`;
    const rows = (r.rows || []).map((x) => `<tr class="rk-${esc(x.kind)} ${x.open ? 'open' : 'closed'}">
        <td class="g-age">${x.ageMin != null ? esc(ageText(x.ageMin)) : ''}</td>
        <td><span class="gtag">${esc(x.kind === 'task' ? 'crew' : x.kind)}</span></td>
        <td class="r-id">${esc(x.id)}</td>
        <td class="r-title" title="${esc(x.routing || '')}">${esc(x.title)}${x.routing && x.kind === 'task' ? `<div class="label">${esc(x.routing)}</div>` : ''}</td>
        <td class="r-to"><span class="arrow">&rarr;</span> <b>${esc(x.to)}</b></td>
        <td class="st ${esc(x.state)}">${esc(x.state)}</td>
      </tr>`).join('');
    body.innerHTML = `<table class="gtable routing"><thead><tr><th>Age</th><th>Via</th><th>Id</th><th>What the owner asked</th><th>Routed to</th><th>State</th></tr></thead><tbody>${rows || '<tr><td colspan="6" class="label">Nothing routed yet.</td></tr>'}</tbody></table>
      <p class="label">Sources: crew tasks with requested_by = owner (closed ones for 48 h), the owner-instructions file (sources.ownerInstructions), and lines sent with "Send to agent" from the lead pane. Korivash (lead) creates and assigns the crew tasks.</p>`;
  }

  function show(view) {
    S.visible.guardian = view === 'guardian'; S.visible.routing = view === 'routing';
    if (S.visible.guardian) { renderGuardian(); if (!S.snap) api.guardianSnapshot().then((s) => { if (s) { S.snap = s; renderAlerts(); renderGuardian(); } }); }
    if (S.visible.routing) { loadRouting(); if (!S.routingTimer) S.routingTimer = setInterval(loadRouting, 60000); }
    else if (S.routingTimer) { clearInterval(S.routingTimer); S.routingTimer = null; }
  }
  function init(hooks) {
    S.hooks = hooks || {};
    api.onGuardian((snap) => { S.snap = snap; renderAlerts(); renderGuardian(); });
    api.guardianSnapshot().then((s) => { if (s) { S.snap = s; renderAlerts(); renderGuardian(); } }).catch(() => {});
    $('#guardian-refresh').addEventListener('click', refresh);
    $('#routing-refresh').addEventListener('click', loadRouting);
  }
  window.GuardianView = { init, show, refresh, loadRouting, snapshot: () => S.snap, routing: () => S.routing, noteForward: () => { if (S.visible.routing) loadRouting(); } };
})();
