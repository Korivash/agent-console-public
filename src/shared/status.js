'use strict';
// Status heuristics for a Claude Code terminal, derived from the PTY output
// stream only (nothing is written to disk).
//
//   stopped  - no process
//   working  - output in the last WORKING_WINDOW_MS, or the "esc to interrupt" footer is on screen
//   waiting  - a recognizable permission / question prompt is on screen
//   limited  - the provider refused: usage/rate limit, quota, overload, lost login
//   idle     - process alive, quiet, no pending question

const WORKING_WINDOW_MS = 5000;
const TAIL_LIMIT = 4000;

// CSI, OSC, and other escape sequences, plus carriage returns.
const ANSI_RE = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]|\r/g;

function stripAnsi(s) {
  return String(s || '').replace(ANSI_RE, '');
}

const WAITING_PATTERNS = [
  /do you want to (proceed|make this edit|create|run|allow|continue|delete|overwrite)/i,
  /yes,? and don'?t ask again/i,
  /\b1\.\s*yes\b/i,
  /\(y\/n\)|\[y\/n\]|\(yes\/no\)/i,
  /press enter to continue/i,
  /trust (this|the) (folder|directory|files)/i,
  /yes, proceed/i,
  /esc to cancel/i,
  /enter to (select|confirm|submit)/i,
  /↑\/↓ to (select|navigate)|↑↓ to navigate|arrow keys to navigate/i,
  /select an option|choose an option/i,
  /allow (this|once|always)\b/i,
  /\[Y\/n\]|\[y\/N\]/,
];

const WORKING_PATTERNS = [/esc to interrupt/i, /ctrl\+c to interrupt/i];

// Provider quota / rate-limit / overload messages (Claude Code, Codex, Gemini CLI). Deliberately narrow:
// an agent merely talking about rate limits in code must not trip this.
const LIMIT_PATTERNS = [
  /\b(usage|rate|spending|token|weekly|daily|session) limit (reached|exceeded|hit)\b/i,
  /\byou(?:'ve| have) (?:hit|reached|exceeded) (?:your|the) (?:\w+ )?(?:usage |rate |spending )?limit\b/i,
  /\blimit (?:will )?resets? (?:at|in) \d/i,
  /\bquota exceeded\b|\bRESOURCE_EXHAUSTED\b|\bexceeded your current quota\b/i,
  /\b429\b[^\n]{0,40}\b(?:too many requests|rate)/i,
  /\bout of (?:extra )?(?:usage|credits)\b/i,
  /\binsufficient (?:credits|quota|balance|funds)\b/i,
  /\b(?:529|503)\b[^\n]{0,30}\boverloaded\b|\boverloaded_error\b/i,
  /\b(?:api|authentication|auth) error\b[^\n]{0,40}\b(?:401|403|invalid api key|not logged in)\b/i,
  /\bplease (?:log|sign) in\b[^\n]{0,40}\b(?:again|to continue)\b|\bnot logged in\b|\brun .{0,20}(?:login|auth)\b[^\n]{0,30}\bto (?:continue|authenticate)/i,
];

/** True when the visible tail looks like Claude is asking the user something. */
function looksWaiting(tailText) {
  const t = stripAnsi(tailText);
  // Idle footer only, nothing pending.
  if (!t.trim()) return false;
  return WAITING_PATTERNS.some((re) => re.test(t));
}

function looksWorking(tailText) {
  const t = stripAnsi(tailText);
  return WORKING_PATTERNS.some((re) => re.test(t));
}

/** True when the provider refused to work: quota, rate limit, overload or lost login. */
function looksLimited(tailText) {
  const t = stripAnsi(tailText);
  if (!t.trim()) return false;
  return LIMIT_PATTERNS.some((re) => re.test(t));
}

/**
 * Tracks one agent's stream. Feed it output chunks, user input, and ask for a
 * status with a clock value. Keeps only a short rolling tail of plain text.
 */
class StatusTracker {
  constructor(opts = {}) {
    this.windowMs = opts.windowMs || WORKING_WINDOW_MS;
    this.tailLimit = opts.tailLimit || TAIL_LIMIT;
    this.running = false;
    this.lastOutputAt = 0;
    this.tail = '';
  }
  start(now = Date.now()) {
    this.running = true;
    this.lastOutputAt = now;
    this.tail = '';
  }
  stop() {
    this.running = false;
    this.tail = '';
  }
  /** Raw PTY output. */
  output(chunk, now = Date.now()) {
    this.lastOutputAt = now;
    const plain = stripAnsi(chunk);
    // The tail is only a detection window; whitespace is collapsed and only
    // the last tailLimit characters are kept.
    this.tail = (this.tail + plain).replace(/[ \t]+/g, ' ');
    if (this.tail.length > this.tailLimit) this.tail = this.tail.slice(-this.tailLimit);
  }
  /** User typed something: any pending prompt is considered answered. */
  input() {
    this.tail = '';
  }
  status(now = Date.now()) {
    if (!this.running) return 'stopped';
    if (now - this.lastOutputAt < this.windowMs) return 'working';
    if (looksWaiting(this.tail)) return 'waiting';
    if (looksLimited(this.tail)) return 'limited';
    if (looksWorking(this.tail)) return 'working';
    return 'idle';
  }
}

module.exports = { StatusTracker, stripAnsi, looksWaiting, looksWorking, looksLimited, WORKING_WINDOW_MS, WAITING_PATTERNS, LIMIT_PATTERNS };
