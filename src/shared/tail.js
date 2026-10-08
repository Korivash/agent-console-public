'use strict';
// Byte-offset tail follower. Never re-reads a whole file: each poll reads only the bytes appended since
// the last poll (at most MAX_READ). Handles truncation/rotation and partial last lines. Read-only.
const fs = require('fs');

const MAX_READ = 64 * 1024;

class FileTail {
  /** guard(file) -> real path or null (allowlist check). Backfill starts at most MAX_READ before EOF. */
  constructor(file, guard, { backfill = MAX_READ } = {}) {
    this.file = file; this.guard = guard; this.backfill = Math.min(backfill, MAX_READ);
    this.offset = null; this.ino = null; this.skipFirst = false;
  }
  /** Returns { lines, skipped } for newly appended complete lines. */
  poll() {
    const out = { lines: [], skipped: 0 };
    let real; let st;
    try { real = this.guard(this.file); if (!real) return out; st = fs.statSync(real); if (!st.isFile()) return out; } catch { return out; }
    if (this.offset !== null && (st.size < this.offset || (this.ino !== null && st.ino && st.ino !== this.ino))) { this.offset = 0; this.skipFirst = false; } // truncated / rotated
    this.ino = st.ino || null;
    if (this.offset === null) {
      this.offset = Math.max(0, st.size - this.backfill);
      this.skipFirst = this.offset > 0;
    }
    if (st.size <= this.offset) return out;
    if (st.size - this.offset > MAX_READ) { this.offset = st.size - MAX_READ; this.skipFirst = true; } // too far behind: jump to the tail
    const len = Math.min(MAX_READ, st.size - this.offset);
    let buf;
    let fd;
    try {
      fd = fs.openSync(real, 'r');
      buf = Buffer.alloc(len);
      const n = fs.readSync(fd, buf, 0, len, this.offset);
      buf = buf.subarray(0, n);
    } catch { return out; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* ignore */ } }
    let start = 0;
    if (this.skipFirst) {
      const nl = buf.indexOf(10);
      if (nl < 0) { if (len < MAX_READ) return out; this.offset += buf.length; this.skipFirst = false; return out; }
      start = nl + 1;
    }
    const last = buf.lastIndexOf(10);
    let end;
    if (last >= start) end = last + 1;
    else if (buf.length >= MAX_READ) end = buf.length; // a 64 KB line without a newline: consume it
    else return out; // wait for the rest of the line
    this.skipFirst = false;
    this.offset += end;
    for (const raw of buf.subarray(start, end).toString('utf8').split('\n')) {
      const line = raw.replace(/\r$/, '');
      if (line.trim()) out.lines.push(line);
    }
    return out;
  }
}

/** Parse JSONL lines; malformed lines are skipped and counted. */
function parseJsonl(lines) {
  const rows = []; let skipped = 0;
  for (const l of lines) { try { const v = JSON.parse(l); if (v && typeof v === 'object') rows.push(v); else skipped++; } catch { skipped++; } }
  return { rows, skipped };
}

module.exports = { FileTail, parseJsonl, MAX_READ };
