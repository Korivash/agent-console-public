'use strict';
const fs = require('fs');

function readGeminiUsage(quotaPath, budgetPaths = [], now = Date.now()) {
  let state = null;
  try {
    const raw = JSON.parse(fs.readFileSync(quotaPath, 'utf8'));
    if (raw && typeof raw.pausedUntil === 'string' && Number.isFinite(Date.parse(raw.pausedUntil))) state = raw;
  } catch { /* missing or corrupt usage file */ }
  if (!state) return { label: 'Gemini: n/a', status: 'na' };
  const paused = Date.parse(state.pausedUntil) > now;
  let calls = 0; let found = false;
  for (const file of budgetPaths || []) {
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Array.isArray(data)) { calls += data.filter((at) => Number.isFinite(Date.parse(at)) && new Date(at).toDateString() === new Date(now).toDateString()).length; found = true; }
    } catch { /* optional */ }
  }
  const until = paused ? `quota out until ${new Date(state.pausedUntil).toISOString().slice(11, 16)}Z` : 'OK';
  return { label: `Gemini: ${until}${found ? ` · ${calls} calls today` : ''}`, status: paused ? 'limited' : 'ok', calls: found ? calls : null, pausedUntil: paused ? state.pausedUntil : null };
}

module.exports = { readGeminiUsage };
