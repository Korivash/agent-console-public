'use strict';
// Run the node:test files in one process. This is also useful in locked-down
// Windows environments where node --test cannot spawn a worker per file.
const fs = require('fs');
const path = require('path');
for (const file of fs.readdirSync(__dirname).filter((name) => name.endsWith('.test.js')).sort()) require(path.join(__dirname, file));
