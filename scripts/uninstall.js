#!/usr/bin/env node
'use strict';
// Remove only the global package (including npm links), never local dependencies.
const { npm } = require('./install');

if (npm(['uninstall', '-g', 'cc-switch']).status === 0) {
  console.log('Global command removed. Config in ~/.cc-switch was kept.');
} else {
  console.error('Uninstall failed. Check `npm uninstall -g cc-switch`.');
  process.exitCode = 1;
}
