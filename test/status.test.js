'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { StatusTracker, stripAnsi, looksWaiting, looksWorking } = require('../src/shared/status');

test('stripAnsi removes CSI/OSC sequences and carriage returns', () => {
  assert.equal(stripAnsi('\x1b[31mred\x1b[0m\r\n\x1b]0;title\x07x'), 'red\nx');
  assert.equal(stripAnsi('\x1b[?25l\x1b[2K\x1b[1;1Hok'), 'ok');
});

test('looksWaiting recognizes Claude Code permission and question prompts', () => {
  const yes = [
    'Edit file src/a.js\n\nDo you want to make this edit to a.js?\n❯ 1. Yes\n  2. Yes, and don\'t ask again\n  3. No\n',
    'Bash command\n  rm -rf dist\nDo you want to proceed?\n  1. Yes\n',
    'Trust this folder? Yes, proceed',
    'Continue? (y/n)',
    'Press Enter to continue',
    'Which approach?  ↑/↓ to select · Enter to confirm · Esc to cancel',
  ];
  for (const s of yes) assert.ok(looksWaiting(s), `should wait: ${s}`);
});

test('looksWaiting ignores ordinary output and the idle footer', () => {
  const no = [
    '',
    '❯ \n? for shortcuts',
    'I approved the plan and the tests pass. Done.',
    'Reading file... 1. first item 2. second item',
    '✻ Thinking… (esc to interrupt)',
  ];
  for (const s of no) assert.ok(!looksWaiting(s), `should not wait: ${s}`);
});

test('looksWorking spots the interrupt footer', () => {
  assert.ok(looksWorking('✻ Crunching… (esc to interrupt)'));
  assert.ok(!looksWorking('❯ \n? for shortcuts'));
});

test('StatusTracker: stopped -> working -> idle -> waiting -> answered', () => {
  const t = new StatusTracker({ windowMs: 5000, tailLimit: 500 });
  assert.equal(t.status(0), 'stopped');
  t.start(1000);
  assert.equal(t.status(1000), 'working');
  t.output('hello\r\n', 2000);
  assert.equal(t.status(4000), 'working');       // within 5s window
  assert.equal(t.status(8000), 'idle');          // quiet, nothing pending
  t.output('Do you want to proceed?\n❯ 1. Yes\n  2. No\n', 9000);
  assert.equal(t.status(9100), 'working');       // fresh output counts as activity first
  assert.equal(t.status(15000), 'waiting');      // then the prompt is recognized
  t.input('1');                                   // user answered
  assert.equal(t.status(15100), 'idle');
  t.output('\x1b[2K✻ Working… (esc to interrupt)', 16000);
  assert.equal(t.status(30000), 'working');      // long quiet tool call still shows as working
  t.stop();
  assert.equal(t.status(31000), 'stopped');
});

test('StatusTracker keeps only a bounded tail', () => {
  const t = new StatusTracker({ tailLimit: 100 });
  t.start(0);
  t.output('x'.repeat(1000), 0);
  assert.equal(t.tail.length, 100);
  t.output('Do you want to proceed? 1. Yes', 0);
  assert.equal(t.status(10000), 'waiting');
});

test('looksLimited: provider quota, rate-limit, overload and lost-login messages', () => {
  const { looksLimited } = require('../src/shared/status');
  const yes = [
    "You've hit your usage limit. Your limit will reset at 3pm (America/Chicago).",
    'Usage limit reached · resets 2:00pm',
    'API Error: 429 {"type":"error","error":{"type":"rate_limit_error","message":"Rate limit exceeded"}}',
    'Error: quota exceeded for quota metric. [429 RESOURCE_EXHAUSTED]',
    'API Error: 529 {"type":"overloaded_error","message":"Overloaded"}',
    "You've reached your weekly limit for GPT-5. Try again in 2 days.",
    'Error: insufficient credits. Add credits to continue.',
    'Not logged in. Run /login to continue.',
  ];
  for (const s of yes) assert.ok(looksLimited(s), `should be limited: ${s}`);
  const no = [
    '',
    'Implementing a rate limiter: the limit is 100 requests per minute.',
    'The quota table has three columns.',
    '❯ \n? for shortcuts',
    'Tests pass; 429 lines changed.',
  ];
  for (const s of no) assert.ok(!looksLimited(s), `should not be limited: ${s}`);
});

test('StatusTracker: limited after quiet period when the tail shows a quota message; cleared by input', () => {
  const t = new StatusTracker({ windowMs: 1000 });
  t.start(0);
  t.output('API Error: 429 rate_limit_error Rate limit exceeded', 10);
  assert.equal(t.status(500), 'working');
  assert.equal(t.status(5000), 'limited');
  t.input();
  assert.equal(t.status(5000), 'idle');
  t.output('Do you want to proceed?\n 1. Yes', 6000);
  assert.equal(t.status(9000), 'waiting', 'a pending question wins over an older limit message');
});
