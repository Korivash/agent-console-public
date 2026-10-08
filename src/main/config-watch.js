'use strict';
const fs = require('fs');

function watchConfig(configPath, reload, { watch = fs.watch, setTimer = setTimeout, clearTimer = clearTimeout, delay = 500 } = {}) {
  let timer = null;
  const watcher = watch(configPath, () => {
    if (timer) clearTimer(timer);
    timer = setTimer(() => { timer = null; reload(); }, delay);
  });
  return { close() { if (timer) clearTimer(timer); watcher.close(); } };
}

module.exports = { watchConfig };
