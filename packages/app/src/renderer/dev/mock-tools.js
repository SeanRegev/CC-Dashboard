// @ts-check
'use strict';
/** Mock `tools.check` for the dev mock core: Claude and Codex are ready, unless startMockCore({ tools }) says otherwise. */

/** @param {any} [seed] */
function toolMethods(seed) {
  return {
    'tools.check': (/** @type {any} */ p) => ({
      claude: { installed: true, signedIn: true }, codex: { installed: true, signedIn: true }, ...seed,
      commands: Object.fromEntries(((p && p.commands) || []).map((/** @type {string} */ c) => [c, true])),
    }),
  };
}

module.exports = { toolMethods };
