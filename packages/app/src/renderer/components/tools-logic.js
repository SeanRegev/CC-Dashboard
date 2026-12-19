// @ts-check
/**
 * Which tools the user has: pure rules, no DOM (tested in tests/unit/tools-logic.test.js).
 * `saved` is the setting `tools` (null until the user or the first check marked them), `custom` the setting
 * `customTools`, `check` the core's tools.check answer (null until it came, or from an older core).
 */
import { PROVIDERS } from '../providers.js';

/** @typedef {{claude: boolean, codex: boolean, custom: boolean}} Marks */
/** @typedef {{id: string, name: string, command: string}} CustomTool */
/** @typedef {{claude: {installed: boolean, signedIn: boolean|null}, codex: {installed: boolean, signedIn: boolean|null}, commands: Record<string, boolean>}} ToolCheck */

/** @param {Marks|null} saved @param {ToolCheck|null} check @returns {Marks|null} null: nothing known yet */
export function marksOf(saved, check) {
  if (saved) return saved;
  if (!check) return null;
  return { claude: check.claude.installed || !check.codex.installed, codex: check.codex.installed, custom: false };
}

/**
 * The Tool choices of the New agent dialog. Never empty.
 * @param {Marks|null} saved @param {CustomTool[]} custom @param {ToolCheck|null} check
 * @returns {{id: string, provider: string, label: string, command?: string}[]}
 */
export function toolChoices(saved, custom, check) {
  const marks = marksOf(saved, check);
  const pick = (/** @type {(id: string) => boolean} */ ok) => PROVIDERS.filter((p) => ok(p.id)).map((p) => ({ id: p.id, provider: p.id, label: p.label }));
  const own = custom.map((t) => ({ id: `custom:${t.id}`, provider: 'custom', label: t.name, command: t.command }));
  const marked = marks ? [...pick((id) => Boolean(/** @type {any} */ (marks)[id])), ...own] : [];
  return marked.length ? marked : [...pick(() => true), ...own];
}

const INSTALL = {
  claude: (/** @type {string|undefined} */ platform) => (platform === 'win32'
    ? { text: 'Run this in PowerShell, then check again.', command: 'irm https://claude.ai/install.ps1 | iex' }
    : { text: 'Run this in a terminal, then check again.', command: 'curl -fsSL https://claude.ai/install.sh | bash' }),
  codex: () => ({ text: 'Run this in a terminal, then check again. Needs Node.js.', command: 'npm install -g @openai/codex' }),
};
const SIGN_IN = { claude: 'claude auth login', codex: 'codex login' };

/**
 * What a row of the tools list says.
 * @param {string} id  'claude' | 'codex', or with `custom` the command
 * @param {ToolCheck|null} check @param {{platform?: string, checking?: boolean, custom?: boolean}} [o]
 * @returns {{text: string, level: 'ok'|'warn'|'none', help?: {text: string, command: string}}}
 */
export function toolStatus(id, check, o = {}) {
  if (o.checking) return { text: 'Checking…', level: 'none' };
  if (!check) return { text: '', level: 'none' };
  if (o.custom) {
    if (!(id in check.commands)) return { text: '', level: 'none' };
    return check.commands[id] ? { text: 'Installed', level: 'ok' } : { text: 'Not found', level: 'warn' };
  }
  const key = id === 'codex' ? 'codex' : 'claude';
  const t = check[key];
  if (!t.installed) return { text: 'Not installed', level: 'warn', help: INSTALL[key](o.platform) };
  if (t.signedIn === false) return { text: 'Not signed in', level: 'warn', help: { text: 'Run this in a terminal, then check again.', command: SIGN_IN[key] } };
  return { text: t.signedIn ? 'Ready' : 'Installed', level: 'ok' };
}

/**
 * Add the user's own tool. @param {CustomTool[]} list @param {string} name @param {string} command
 * @returns {{list?: CustomTool[], error?: string}}
 */
export function addTool(list, name, command) {
  const n = name.trim();
  const c = command.trim();
  if (!n) return { error: 'Give the tool a name.' };
  if (!c) return { error: 'Type the command that starts it.' };
  if ([...PROVIDERS.map((p) => p.label), ...list.map((t) => t.name)].some((x) => x.toLowerCase() === n.toLowerCase())) return { error: `There is already a tool called ${n}.` };
  return { list: [...list, { id: Math.random().toString(36).slice(2, 10), name: n, command: c }] };
}
