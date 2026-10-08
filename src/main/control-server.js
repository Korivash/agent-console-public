'use strict';

const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const CONTROL_FILE = path.join(os.homedir(), '.agent-console', 'control.json');
const MAX_BODY = 4096; // a relayed line (<= 2000 chars + prefix) must fit as JSON
const MAX_SEND_CHARS = 2100;
const STAGGER_MS = 3000;
const { saveRunningAgents } = require('../shared/save-all');

function isLoopback(address) {
  if (!address) return false;
  const normalized = address.startsWith('::ffff:') ? address.slice(7) : address;
  return normalized === '::1' || normalized === '127.0.0.1' || normalized.startsWith('127.');
}

function safeTokenEqual(got, expected) {
  if (typeof got !== 'string' || typeof expected !== 'string') return false;
  const a = Buffer.from(got); const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function json(res, status, data) {
  const body = Buffer.from(JSON.stringify(data));
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': body.length, 'cache-control': 'no-store' });
  res.end(body);
}

/** One plain line for an agent terminal: no Enter / ESC / Ctrl-C can ride along (same rule as routing:forward). */
const LINE_JUNK = new RegExp('[' + ['x00-', 'x1f', 'x7f-', 'x9f', 'u200b-', 'u200f', 'u2028', 'u2029', 'ufeff'].map((p) => String.fromCharCode(92) + p).join('') + ']+', 'g');
function sanitizeLine(text) {
  // C0/C1 controls (0x9B is an 8-bit CSI), zero-width marks, line/paragraph separators and BOM all become spaces.
  return String(text || '').replace(LINE_JUNK, ' ').trim().slice(0, MAX_SEND_CHARS);
}

// `forward(to, line, from)` lets main.js record the line in the Routing view; optional.
function createControlServer({ agents: agentSource, ptys, effectiveAgent = (agent) => agent, filePath = CONTROL_FILE, now = () => new Date().toISOString(), schedule = setTimeout, forward = null }) {
  const token = crypto.randomBytes(32).toString('hex');
  let server;
  // `agents` may be a getter so a config reload (agents added/removed in Settings) is visible to the bot.
  const listAgents = () => { const a = typeof agentSource === 'function' ? agentSource() : agentSource; return Array.isArray(a) ? a : []; };

  // Sliding-window cap on /send (the bot has its own 10/min): a local process holding the token can't flood a terminal.
  const sendTimes = []; const SEND_PER_MIN = 20;
  async function readBody(req) {
    const hasBody = (req.headers['content-length'] && req.headers['content-length'] !== '0') || req.headers['transfer-encoding'];
    if (req.method === 'POST' && hasBody && !/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) throw Object.assign(new Error('content-type must be application/json'), { status: 415 });
    const chunks = []; let length = 0;
    for await (const chunk of req) {
      length += chunk.length;
      if (length > MAX_BODY) throw Object.assign(new Error('body too large'), { status: 413 });
      chunks.push(chunk);
    }
    if (!length) return {};
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { throw Object.assign(new Error('invalid JSON'), { status: 400 }); }
  }

  function hostOk(host, port) {
    return host === `127.0.0.1:${port}` || host === `localhost:${port}`;
  }

  async function handle(req, res) {
    if (!isLoopback(req.socket.remoteAddress)) return json(res, 403, { error: 'loopback only' });
    if (!server || !hostOk(req.headers.host, server.address() && server.address().port)) return json(res, 403, { error: 'bad host' });
    if (!safeTokenEqual(req.headers['x-console-token'], token)) return json(res, 401, { error: 'unauthorized' });
    const url = new URL(req.url, 'http://127.0.0.1');
    let body;
    try { body = await readBody(req); } catch (error) { return json(res, error.status || 400, { error: error.message }); }
    const agents = listAgents();
    if (req.method === 'GET' && url.pathname === '/agents') {
      return json(res, 200, agents.map((agent) => {
        const session = ptys.get ? ptys.get(agent.name) : null;
        const running = ptys.isRunning(agent.name);
        return { name: agent.name, group: agent.group || '', running, status: running ? (session && session.status) || 'working' : 'stopped',
          model: effectiveAgent(agent).model || agent.model || '', startedAt: session && session.startedAt || null,
          exitCode: !running && session ? session.exitCode : null };
      }));
    }
    if (req.method !== 'POST') return json(res, 404, { error: 'not found' });
    if (url.pathname === '/agents/restart-all') {
      const selected = agents.filter((a) => a.group !== 'Lead' && ptys.isRunning(a.name));
      selected.forEach((agent, index) => schedule(() => { Promise.resolve().then(() => ptys.restart(effectiveAgent(agent))).catch(() => {}); }, index * STAGGER_MS));
      return json(res, 200, selected.map((a) => a.name));
    }
    if (url.pathname === '/agents/save-all') {
      return json(res, 200, saveRunningAgents(agents, ptys));
    }
    const match = /^\/agents\/([^/]+)\/(restart|send)$/.exec(url.pathname);
    if (!match) return json(res, 404, { error: 'not found' });
    let name;
    try { name = decodeURIComponent(match[1]); } catch { return json(res, 404, { error: 'unknown agent' }); }
    const agent = agents.find((a) => a.name === name);
    if (!agent) return json(res, 404, { error: 'unknown agent' });
    if (match[2] === 'send') {
      // Types ONE line into the agent's own terminal and presses Enter - exactly what the console's "Send to agent" box
      // does. Nothing is executed here; the agent's own permission system decides what happens with the text.
      const clean = sanitizeLine(body && body.text);
      if (!clean) return json(res, 400, { error: 'nothing to send' });
      if (!ptys.isRunning(agent.name)) return json(res, 409, { error: `${agent.name} is not running` });
      const t = Date.now(); while (sendTimes.length && t - sendTimes[0] > 60_000) sendTimes.shift();
      if (sendTimes.length >= SEND_PER_MIN) return json(res, 429, { error: 'rate limited' });
      sendTimes.push(t);
      const from = (typeof (body && body.from) === 'string' && body.from.replace(/[^\w .()-]/g, '').slice(0, 40)) || 'control endpoint';
      // The endpoint labels every line itself, so a line can never start with '/' or '!' (slash / shell commands in an agent CLI).
      const line = clean.startsWith('[') ? clean : `[${from}] ${clean}`.slice(0, MAX_SEND_CHARS);
      const ok = ptys.send(agent.name, line);
      if (typeof forward === 'function') { try { forward(agent.name, line, from, !!ok); } catch { /* routing view only */ } }
      return ok ? json(res, 200, { ok: true, chars: line.length }) : json(res, 500, { error: 'write failed' });
    }
    if (agent.group === 'Lead' && (!body || body.includeLead !== true)) return json(res, 403, { error: 'includeLead required' });
    try { return json(res, 200, await ptys.restart(effectiveAgent(agent)) || { ok: true }); }
    catch (error) { return json(res, 500, { error: error.message }); }
  }

  return {
    token,
    async start() {
      server = http.createServer((req, res) => {
        handle(req, res).catch(() => { try { if (!res.headersSent) json(res, 500, { error: 'internal error' }); else res.end(); } catch { /* ignore */ } });
      });
      server.on('error', () => { /* post-listen errors must never crash the main process */ });
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
      const info = { port: server.address().port, token, pid: process.pid, startedAt: now() };
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      const temporary = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
      try { fs.writeFileSync(temporary, JSON.stringify(info), { flag: 'wx' }); fs.renameSync(temporary, filePath); }
      catch (error) { try { fs.unlinkSync(temporary); } catch { /* ignore */ } server.close(); throw error; }
      return info;
    },
    async stop() {
      if (server) { const closing = server; server = null; await new Promise((resolve) => closing.close(resolve)); }
      try { fs.unlinkSync(filePath); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    },
  };
}

module.exports = { CONTROL_FILE, MAX_BODY, MAX_SEND_CHARS, STAGGER_MS, createControlServer, isLoopback, sanitizeLine };
