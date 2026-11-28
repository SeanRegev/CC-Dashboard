// @ts-check
/**
 * Loadout (M5 track D): the Library's "Code index (codegraph)" item. Pure helpers: what the entry in a space's
 * `settings.mcp` looks like, whether a space has it, and the `spaces.update` patch that adds or removes it.
 * The core turns `settings.mcp` into <CC_HOME>/spaces/<id>/mcp.json and `--mcp-config` (core/src/loadout.js).
 */

/** The pinned codegraph release (docs/INDEXER.md). */
export const CODEGRAPH_VERSION = '1.6.5';
export const CODEGRAPH_ID = 'codegraph';

/**
 * The server entry for a space: pinned version, telemetry off.
 * @param {string} spacePath @returns {import('../../../../shared/protocol.js').McpServer}
 */
export function codegraphEntry(spacePath) {
  return {
    command: 'npx',
    args: ['-y', `@colbymchenry/codegraph@${CODEGRAPH_VERSION}`, 'serve', '--mcp', '--no-telemetry', '--path', spacePath],
    env: { CODEGRAPH_TELEMETRY: '0' },
    libraryId: CODEGRAPH_ID,
  };
}

/** @param {any} space */
export function hasCodegraph(space) {
  const mcp = space && space.settings && space.settings.mcp;
  return Boolean(mcp && mcp[CODEGRAPH_ID] && mcp[CODEGRAPH_ID].libraryId === CODEGRAPH_ID);
}

/**
 * The `settings` for spaces.update that turns the index on or off and leaves other servers alone.
 * @param {any} space @param {boolean} on @returns {{mcp: Record<string, any>|null}}
 */
export function codegraphPatch(space, on) {
  /** @type {Record<string, any>} */
  const mcp = { ...((space && space.settings && space.settings.mcp) || {}) };
  if (on) mcp[CODEGRAPH_ID] = codegraphEntry(space.path);
  else delete mcp[CODEGRAPH_ID];
  return { mcp: Object.keys(mcp).length ? mcp : null };
}
