// @ts-check
'use strict';
/**
 * Loadout (contract v5): MCP servers per space. Owner: track D (M5). Wave 0 stub.
 *
 * Space.settings.mcp → <CC_HOME>/spaces/<spaceId>/mcp.json → `--mcp-config <file>` when an agent of that space
 * starts. Nothing is written to the user's ~/.claude.json. The Library's "Code index (codegraph)" item adds an entry
 * (libraryId "codegraph", pinned version, --no-telemetry). See docs/M5.md "D. Loadout, updates and M4 follow-ups".
 */

class Loadout {
  /** @param {import('./core').Core} core */
  constructor(core) { this.core = core; }

  /**
   * Extra claude arguments for an agent's launch (core.launch appends them).
   * @param {any} agent @returns {string[]}
   */
  launchArgs(agent) { void agent; return []; }

  /** The last agent of a space ended: stop helper processes its MCP servers left behind. @param {string} spaceId */
  onSpaceIdle(spaceId) { void spaceId; }
}

module.exports = { Loadout };
