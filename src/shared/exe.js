'use strict';
// Resolve a bare command name ("codex", "claude") to a real file the way cmd.exe would:
// PATH directories x PATHEXT. ConPTY's CreateProcess does not do this for us, so an npm
// shim such as codex.cmd "starts" and exits with code 2 unless we hand it the full name.
const fs = require('fs');
const path = require('path');

const DEFAULT_PATHEXT = ['.COM', '.EXE', '.BAT', '.CMD'];

function pathExts(env) {
  const raw = String((env && (env.PATHEXT || env.Pathext)) || '').split(';').map((s) => s.trim()).filter(Boolean);
  const list = raw.length ? raw : DEFAULT_PATHEXT;
  // Keep the cmd.exe order but prefer real executables over batch shims when both exist.
  return [...list.filter((e) => /^\.(exe|com)$/i.test(e)), ...list.filter((e) => !/^\.(exe|com)$/i.test(e))];
}
function pathDirs(env) {
  return String((env && (env.PATH || env.Path)) || '').split(path.delimiter).map((s) => s.trim().replace(/^"|"$/g, '')).filter(Boolean);
}
function isFile(p, exists) {
  try { return exists ? exists(p) : fs.statSync(p).isFile(); } catch { return false; }
}

/**
 * Returns { file, found }. `file` is what to spawn: the resolved full path when the command was found on
 * PATH, otherwise the input unchanged (so spawn still reports a clear error). Absolute/relative paths are
 * returned as given unless they lack an extension that PATHEXT supplies.
 */
function resolveExe(file, env = process.env, exists = null) {
  const name = String(file || '').trim();
  if (!name) return { file: name, found: false };
  const hasDir = /[\\/]/.test(name);
  const hasExt = path.extname(name) !== '';
  if (hasDir) {
    if (isFile(name, exists)) return { file: name, found: true };
    if (!hasExt) for (const ext of pathExts(env)) if (isFile(name + ext, exists)) return { file: name + ext, found: true };
    return { file: name, found: false };
  }
  const candidates = hasExt ? [name] : pathExts(env).map((ext) => name + ext);
  for (const dir of pathDirs(env)) {
    for (const c of candidates) { const full = path.join(dir, c); if (isFile(full, exists)) return { file: full, found: true }; }
  }
  return { file: name, found: false };
}

module.exports = { resolveExe, pathExts, pathDirs };
