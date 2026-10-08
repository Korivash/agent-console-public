'use strict';
/* global window, document */
// Pipeline Brain view: one live timeline of everything the pipeline writes to its own logs. Events come
// from the main process (read-only file tails); nothing here calls a model or the network.
(() => {
  const api = window.agentConsole;
  const $ = (s, r = document) => r.querySelector(s);
  const CAP = 5000;       // events kept in memory
  const SHOW = 500;       // rows rendered at once
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // Agent chips use themeable CSS variables (chip-1..8 plus semantic ones), so a theme change recolors them.
  const COLORS = {
    zuke: 'chip-1', thomas: 'chip-2', orion: 'chip-3', sol: 'chip-4', nimbus: 'chip-5', iris: 'chip-6', cipher: 'chip-7',
    scout: 'chip-8', juno: 'chip-6', onyx: 'chip-1', '15m': 'chip-2', broker: 'ok', settle: 'ok', risk: 'bad',
    claude: 'accent', codex: 'chip-5', instant: 'warn', loop: 'muted', crew: 'chip-3', arena: 'chip-8',
  };
  const varOf = (agent) => {
    const k = String(agent).toLowerCase();
    if (COLORS[k]) return COLORS[k];
    let h = 0; for (let i = 0; i < k.length; i++) h = (h * 31 + k.charCodeAt(i)) % 8;
    return `chip-${h + 1}`;
  };
  const colorOf = (agent) => `var(--${varOf(agent)});--ink:var(--${varOf(agent)}-ink)`;
  const SRC_LABEL = { loop: 'loop.log', turns: 'turns', providers: 'providers', lead: 'lead notes', proposals: 'proposals', team: 'fills', desk: '15m desk', crew: 'crew', hub: 'hub', digest: 'digest', media: 'media', shop: 'shop' };
  const STEP_LABEL = { research: 'RESEARCH', verify: 'VERIFY', propose: 'PROPOSE', decide: 'DECIDE', fill: 'FILL', settle: 'SETTLE' };
  const STEP_ORDER = { research: 0, verify: 1, propose: 2, decide: 3, fill: 4, settle: 5 };

  const S = {
    events: [], byId: new Map(), agents: new Set(), srcs: new Set(), q: '', mode: 'timeline', stuck: true, unseen: 0,
    open: new Set(), grpOpen: new Map(), lastSaid: new Map(), skipped: 0, onyx: [], visible: false, dirty: true, hooks: {}, timer: null, saidTimer: null,
  };

  // ---------- ingest ----------
  function ingest(list) {
    for (const ev of list || []) {
      if (!ev || !ev.id) continue;
      const old = S.byId.get(ev.id);
      if (old) {
        Object.assign(old, ev);
        S.events.splice(S.events.indexOf(old), 1); insertSorted(old);
      } else { S.byId.set(ev.id, ev); insertSorted(ev); if (!S.stuck) S.unseen++; }
      const k = String(ev.agent).toLowerCase();
      if (ev.src !== 'providers' && ev.level !== 'dim' || !S.lastSaid.has(k)) {
        const cur = S.lastSaid.get(k);
        if (!cur || ev.t >= cur.t) S.lastSaid.set(k, { t: ev.t, text: ev.text, level: ev.level });
      }
    }
    if (S.events.length > CAP) { for (const d of S.events.splice(0, S.events.length - CAP)) S.byId.delete(d.id); }
    S.dirty = true;
    schedule();
    scheduleSaid();
  }
  function insertSorted(ev) {
    const a = S.events;
    let lo = 0; let hi = a.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (a[mid].t <= ev.t) lo = mid + 1; else hi = mid; }
    a.splice(lo, 0, ev);
  }

  // Re-render at most ~1.5x per second while events stream in: 500 rows of innerHTML over RDP is not free.
  function schedule() { if (S.timer || !S.visible) return; S.timer = setTimeout(() => { S.timer = null; render(); }, 650); }
  function scheduleSaid() { if (S.saidTimer) return; S.saidTimer = setTimeout(() => { S.saidTimer = null; if (S.hooks.onSaid) S.hooks.onSaid(); }, 1500); }

  // ---------- filtering (mirrors shared/brain.js matches) ----------
  function visibleEvents() {
    const q = S.q.trim().toLowerCase();
    return S.events.filter((ev) => {
      if (S.agents.size && !S.agents.has(String(ev.agent).toLowerCase())) return false;
      if (S.srcs.size && !S.srcs.has(ev.src)) return false;
      if (q && !`${ev.agent} ${ev.text} ${ev.detail || ''} ${(ev.tickers || []).join(' ')}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }
  const hhmmss = (t) => { const d = new Date(t); return d.toTimeString().slice(0, 8); };
  const dayOf = (t) => new Date(t).toDateString();
  const chip = (agent) => `<span class="chip" style="--c:${colorOf(agent)}" data-agent="${esc(String(agent).toLowerCase())}">${esc(agent)}</span>`;

  function rowHtml(ev) {
    const open = S.open.has(ev.id);
    const has = !!ev.detail;
    const cnt = ev.count > 1 ? `<span class="cnt">x${ev.count}</span>` : '';
    return `<div class="ev lvl-${ev.level || 'info'}${open ? ' open' : ''}${has ? ' has' : ''}" data-id="${esc(ev.id)}">` +
      `<time>${hhmmss(ev.t)}</time>${chip(ev.agent)}<span class="src">${esc(SRC_LABEL[ev.src] || ev.src)}</span>` +
      `<span class="txt">${esc(ev.text)}</span>${cnt}${has ? `<span class="caret">${open ? '-' : '+'}</span>` : ''}` +
      (open && has ? `<pre class="detail">${esc(ev.detail)}</pre>` : '') + '</div>';
  }

  function renderChips(evs) {
    const counts = new Map(); const sc = new Map();
    for (const ev of S.events) { const k = String(ev.agent); const lk = k.toLowerCase(); const c = counts.get(lk) || { name: k, n: 0 }; c.n++; counts.set(lk, c); sc.set(ev.src, (sc.get(ev.src) || 0) + 1); }
    const top = [...counts.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, 22);
    const keys = new Set(top.map(([k]) => k)); for (const k of S.agents) if (!keys.has(k) && counts.has(k)) top.push([k, counts.get(k)]);
    top.sort((a, b) => a[1].name.localeCompare(b[1].name));
    $('#brain-agent-chips').innerHTML = top.map(([k, c]) => `<button class="fchip${S.agents.has(k) ? ' on' : ''}" data-fagent="${esc(k)}" style="--c:${colorOf(c.name)}">${esc(c.name)} <i>${c.n}</i></button>`).join('');
    $('#brain-src-chips').innerHTML = [...sc.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => `<button class="fchip src${S.srcs.has(k) ? ' on' : ''}" data-fsrc="${esc(k)}">${esc(SRC_LABEL[k] || k)} <i>${n}</i></button>`).join('')
      + ((S.agents.size || S.srcs.size || S.q) ? '<button class="fchip clear" data-fclear="1">clear filters</button>' : '');
    $('#brain-status').textContent = `${evs.length} shown / ${S.events.length} events${S.skipped ? ` / ${S.skipped} unreadable lines skipped` : ''}`;
    const one = S.agents.size === 1 ? [...S.agents][0] : null;
    const btn = $('#brain-open-term'); btn.hidden = !one; if (one) { btn.dataset.agent = one; btn.textContent = `Open ${counts.has(one) ? counts.get(one).name : one} pane`; }
  }

  function renderOnyx() {
    $('#brain-onyx').innerHTML = S.onyx.length ? S.onyx.map((o) => `<div class="onyx ${esc(String(o.lean).toLowerCase())}${o.fresh ? '' : ' stale'}" title="${esc(o.line)}"><b>${esc(o.asset)}</b><span class="lean">${esc(o.lean)}</span><span class="line">${esc(o.line)}</span></div>`).join('') : '<div class="onyx none">onyx signal: no data</div>';
  }

  function timelineHtml(evs) {
    const slice = evs.slice(-SHOW);
    let day = ''; let out = evs.length > SHOW ? `<div class="more">${evs.length - SHOW} older events hidden (use filters or search)</div>` : '';
    for (const ev of slice) {
      const d = dayOf(ev.t);
      if (d !== day) { day = d; out += `<div class="day">${esc(d)}</div>`; }
      out += rowHtml(ev);
    }
    return out || '<div class="empty-brain">No events yet. Waiting for the pipeline to write something...</div>';
  }

  function conversationHtml(evs) {
    const groups = [];
    const by = new Map();
    for (const ev of evs) {
      if (!ev.conv || !ev.tickers || !ev.tickers.length) continue;
      for (const tk of ev.tickers) {
        let g = by.get(tk); if (!g) { g = { ticker: tk, steps: [], last: 0, outcome: null }; by.set(tk, g); groups.push(g); }
        g.steps.push(ev); g.last = Math.max(g.last, ev.t); if (ev.conv === 'settle') g.outcome = ev.level;
      }
    }
    const CHAIN = new Set(['propose', 'decide', 'fill', 'settle']); // a conversation needs a hand-off, not just verify/research noise
    const real = groups.filter((g) => g.steps.some((e) => CHAIN.has(e.conv)));
    real.sort((a, b) => a.last - b.last);
    const shown = real.slice(-60);
    if (!shown.length) return '<div class="empty-brain">No agent-to-agent chains yet (research packet, Orion verify, Zuke propose, Thomas decide, broker fill, settle).</div>';
    let out = '';
    shown.forEach((g, i) => {
      g.steps.sort((a, b) => (a.t - b.t) || ((STEP_ORDER[a.conv] || 0) - (STEP_ORDER[b.conv] || 0)));
      const open = S.grpOpen.has(g.ticker) ? S.grpOpen.get(g.ticker) : i >= shown.length - 6;
      const badge = g.outcome ? `<span class="badge ${g.outcome}">${g.outcome === 'good' ? 'WIN' : 'LOSS'}</span>` : '<span class="badge live">open</span>';
      out += `<div class="grp"><div class="gh" data-g="${esc(g.ticker)}"><span class="caret">${open ? 'v' : '>'}</span><b>${esc(g.ticker)}</b>${badge}<span class="gl">${g.steps.length} steps, last ${hhmmss(g.last)}</span></div>`;
      if (open) {
        out += '<div class="steps">';
        for (const ev of g.steps) out += `<div class="step lvl-${ev.level}" data-id="${esc(ev.id)}"><time>${hhmmss(ev.t)}</time><span class="stp">${STEP_LABEL[ev.conv] || ev.conv}</span>${chip(ev.agent)}<span class="txt">${esc(ev.count > 1 && ev.tickers.length > 1 ? `${ev.agent} (batch of ${ev.tickers.length} markets, ${ev.count} lines)` : ev.text)}</span></div>`;
        out += '</div>';
      }
      out += '</div>';
    });
    return out;
  }

  function render(force) {
    if (!S.visible && !force) return;
    const list = $('#brain-list');
    const sel = window.getSelection && window.getSelection();
    if (!force && sel && !sel.isCollapsed && list.contains(sel.anchorNode)) { schedule(); return; } // do not wipe a text selection
    S.dirty = false;
    const evs = visibleEvents();
    renderChips(evs);
    renderOnyx();
    const prevTop = list.scrollTop;
    list.innerHTML = S.mode === 'conversation' ? conversationHtml(evs) : timelineHtml(evs);
    if (S.stuck) list.scrollTop = list.scrollHeight; else list.scrollTop = prevTop;
    $('#brain-jump').hidden = S.stuck;
    $('#brain-jump').textContent = S.unseen ? `Paused - ${S.unseen} new, jump to latest` : 'Paused - jump to latest';
    for (const b of document.querySelectorAll('#brain-mode button')) b.classList.toggle('active', b.dataset.m === S.mode);
  }

  // ---------- interactions ----------
  function wire() {
    const list = $('#brain-list');
    list.addEventListener('scroll', () => {
      const atBottom = list.scrollTop + list.clientHeight >= list.scrollHeight - 40;
      if (atBottom !== S.stuck) { S.stuck = atBottom; if (atBottom) S.unseen = 0; $('#brain-jump').hidden = atBottom; if (!atBottom) $('#brain-jump').textContent = 'Paused - jump to latest'; }
    });
    list.addEventListener('click', (e) => {
      const gh = e.target.closest('.gh');
      if (gh) { const t = gh.dataset.g; const cur = S.grpOpen.has(t) ? S.grpOpen.get(t) : null; const was = cur === null ? gh.querySelector('.caret').textContent === 'v' : cur; S.grpOpen.set(t, !was); render(true); return; }
      const ch = e.target.closest('.chip');
      if (ch) { toggleAgent(ch.dataset.agent); return; }
      const row = e.target.closest('.ev.has');
      if (row) {
        const id = row.dataset.id;
        if (S.open.has(id)) S.open.delete(id); else S.open.add(id);
        const ev = S.byId.get(id); if (!ev) return;
        const tmp = document.createElement('div'); tmp.innerHTML = rowHtml(ev); row.replaceWith(tmp.firstChild);
      }
    });
    $('#brain-jump').addEventListener('click', () => { S.stuck = true; S.unseen = 0; render(true); });
    $('#brain-agent-chips').addEventListener('click', (e) => { const b = e.target.closest('[data-fagent]'); if (b) toggleAgent(b.dataset.fagent); });
    $('#brain-src-chips').addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.fclear) { S.agents.clear(); S.srcs.clear(); S.q = ''; $('#brain-search').value = ''; fireFilter(); }
      else if (b.dataset.fsrc) { const k = b.dataset.fsrc; if (S.srcs.has(k)) S.srcs.delete(k); else S.srcs.add(k); render(true); }
    });
    $('#brain-search').addEventListener('input', (e) => { S.q = e.target.value; render(true); });
    for (const b of document.querySelectorAll('#brain-mode button')) b.addEventListener('click', () => { S.mode = b.dataset.m; S.stuck = true; render(true); });
    $('#brain-open-term').addEventListener('click', (e) => { if (S.hooks.openTerminal) S.hooks.openTerminal(e.currentTarget.dataset.agent); });
  }
  function fireFilter() { render(true); if (S.hooks.onFilter) S.hooks.onFilter([...S.agents]); }
  function toggleAgent(name) {
    const k = String(name || '').toLowerCase(); if (!k) return;
    if (S.agents.has(k)) S.agents.delete(k); else { S.agents.clear(); S.agents.add(k); }
    S.stuck = true; fireFilter();
  }

  async function init(hooks) {
    S.hooks = hooks || {};
    wire();
    api.onBrainEvents((b) => { S.skipped = b.skipped || 0; ingest(b.events); });
    api.onBrainOnyx((o) => { S.onyx = o || []; if (S.visible) renderOnyx(); });
    const snap = await api.brainSnapshot();
    if (snap) { S.skipped = snap.skipped || 0; S.onyx = snap.onyx || []; ingest(snap.events); }
  }
  function show(v) { S.visible = !!v; if (v) { S.stuck = true; render(true); } }

  window.Brain = {
    init, show, toggleAgent, ingest,
    lastSaid: (name) => S.lastSaid.get(String(name).toLowerCase()) || null,
    activeAgents: () => [...S.agents],
    setMode: (m) => { S.mode = m; render(true); },
    _state: S,
  };
})();
