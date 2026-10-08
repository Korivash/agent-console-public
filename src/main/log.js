'use strict';
// Persistent main-process log: %APPDATA%/agent-console/main.log (PTY load/spawn failures, IPC exceptions).
const fs = require('fs');
const path = require('path');

let file = null;
function init(dir) {
  try { fs.mkdirSync(dir, { recursive: true }); file = path.join(dir, 'main.log'); } catch { file = null; }
  try { if (file && fs.statSync(file).size > 1024 * 1024) fs.renameSync(file, file + '.old'); } catch { /* none yet */ }
}
function log(level, ...parts) {
  const line = `${new Date().toISOString()} [${level}] ${parts.map((p) => (p instanceof Error ? (p.stack || p.message) : typeof p === 'string' ? p : JSON.stringify(p))).join(' ')}\n`;
  if (file) { try { fs.appendFileSync(file, line); } catch { /* ignore */ } }
  return line;
}
module.exports = { init, info: (...a) => log('info', ...a), error: (...a) => log('error', ...a), get file() { return file; } };
