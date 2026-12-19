// @ts-check
'use strict';
// Loaded into the core by the README screenshot scripts (NODE_OPTIONS=--require): your own Claude sessions,
// outside the demo projects, must not be in a public picture. It lists only the sessions of $CC_DEMO_DIR.
const fs = require('fs');
const path = require('path');

const demo = path.resolve(process.env.CC_DEMO_DIR || path.join(require('os').homedir(), 'cc-demo')).toLowerCase();
const readdirSync = fs.readdirSync;
fs.readdirSync = /** @type {any} */ ((/** @type {any} */ dir, /** @type {any} */ opts) => {
  const names = /** @type {any} */ (readdirSync)(dir, opts);
  if (typeof dir !== 'string' || opts || !/[\\/]\.claude[\\/]sessions$/.test(dir)) return names;
  return names.filter((/** @type {string} */ n) => {
    try {
      const cwd = path.resolve(String(JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')).cwd)).toLowerCase();
      return cwd === demo || cwd.startsWith(demo + path.sep);
    } catch { return false; }
  });
});
