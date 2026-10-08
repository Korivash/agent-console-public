'use strict';
const fs = require('fs');

function sanitizeProviders(raw) {
  const list = Array.isArray(raw) ? raw : (raw && raw.providers) || [];
  return list.filter((p) => p && typeof p.id === 'string' && /^[\w /-]{1,40}$/.test(p.id) && !['__proto__', 'prototype', 'constructor'].includes(p.id) && Array.isArray(p.models))
    .map((p) => ({ id: p.id, label: String(p.label || p.id), exe: String(p.exe || ''), args: Array.isArray(p.args) ? p.args.filter((a) => typeof a === 'string') : [], models: p.models.filter((m) => m && /^[\w.-]{1,80}$/.test(m.id)).map((m) => ({ id: m.id, label: String(m.label || m.id) })) }))
    .filter((p) => p.models.length);
}
function loadProviders(file) { try { return sanitizeProviders(JSON.parse(fs.readFileSync(file, 'utf8'))); } catch { return []; } }
function findModel(providers, id) { for (const p of sanitizeProviders(providers)) { const m = p.models.find((x) => x.id === id); if (m) return { provider: p.id, model: m.id }; } return null; }
module.exports = { sanitizeProviders, loadProviders, findModel };
