// @ts-check
'use strict';
/**
 * The ready-made subagents every Main session starts with, given to Claude Code as `--agents '<json>'`. Claude picks
 * one by matching its job to the descriptions. Pure functions: no core, no I/O.
 *
 * The names start with `cc-` because a flag agent overrides a project's or user's agent of the same name. Their icons
 * and labels are in protocol.js SUBAGENT_TYPES.
 *
 * Keep the texts short: the descriptions are in Main's context on every turn, and the JSON is on the command line
 * (cmd.exe: 8,191 characters after escaping). Plain ASCII only, one line, and none of & | < > ^ % !, which cmd.exe treats
 * specially. tests/core/crew.test.js checks this.
 */
const { difficultyRow } = require('./orchestrate/router');

/**
 * @typedef {{description: string, prompt: string, tools?: string[], model?: string, effort?: string}} CrewAgent
 */

const WORKER_PROMPT = 'Do only the job given; others may be editing this folder too. Run the relevant tests. Reply briefly: changes, test results, doubts.';

/** What sets the five worker levels apart (index 0 is level 1). */
const WORKERS = Object.freeze([
  'a trivial edit, such as a typo, a rename or one line',
  'a small, clear change, usually in one file',
  'a normal feature or bug fix in a few files',
  'hard work, or work that spans several parts of the code',
  'risky work: security, possible data loss, architecture. Show its result to the user for review, and do not treat the work as finished before the user agrees',
]);

/** The specialists: the difficulty level their model and effort come from, and their texts. */
const SPECIALISTS = Object.freeze([
  { id: 'cc-research', level: 2, tools: ['Read', 'Grep', 'Glob', 'WebSearch', 'WebFetch'],
    description: 'Finds things out in the code or on the web. Read-only.',
    prompt: 'Answer the question. Change nothing. Reply briefly: answer first, then sources (file:line or link) and what you could not confirm.' },
  { id: 'cc-docs', level: 2,
    description: 'Writes or updates documentation, READMEs and comments.',
    prompt: 'Write plain, short sentences. Check every claim against the code. Do not change code behavior. Reply briefly: changes, doubts.' },
  { id: 'cc-tests', level: 3,
    description: 'Writes, fixes or runs tests.',
    prompt: 'Follow the style of the existing tests and run them. Never weaken a test to make it pass. Reply briefly: coverage, results, bugs found.' },
  { id: 'cc-reviewer', level: 3, tools: ['Read', 'Grep', 'Glob', 'Bash'],
    description: 'Reviews a finished change for bugs and missing tests. Read-only.',
    prompt: 'Review the change. Never change files: use Bash only for git diff, git log and tests. Reply briefly: real problems only, worst first, with file:line and reason, or say there are none.' },
  { id: 'cc-design', level: 4,
    description: 'Designs and builds user interface: layout, styling, wording, accessibility.',
    prompt: 'Follow the existing look and components. Check keyboard use, contrast and small sizes. Reply briefly: changes, doubts.' },
  { id: 'cc-debug', level: 4,
    description: 'Finds the cause of a bug that is not obvious, and fixes it.',
    prompt: 'Reproduce the bug and prove its root cause before changing anything. Make the smallest fix and add a test. Reply briefly: cause, fix, test results, doubts.' },
]);

/** The advisor's description asks for rare use and a summary. These are instructions to Claude, not limits. */
const ADVISOR = Object.freeze({
  description: 'A strong second opinion. Use only for a hard decision or when stuck after two failed attempts, at most once per job, never for routine work. '
    + 'Send a summary of at most 200 words: goal, options, what was tried, the question. Never paste the conversation or whole files.',
  prompt: 'Answer from the summary in at most 200 words: recommendation first, then the main reason and risk. Read at most two files, only if needed.',
  tools: ['Read'],
});

/**
 * The model and effort of a difficulty level. '' and 'default' are left out: the subagent then uses Main's.
 * @param {any} space @param {number} level
 */
function levelOf(space, level) {
  const row = difficultyRow(space, level);
  return {
    ...(row.model && row.model !== 'default' ? { model: row.model } : {}),
    ...(row.effort ? { effort: row.effort } : {}),
  };
}

/**
 * The subagent definitions for a space's Main, keyed by name.
 * @param {any} space  its difficulty table gives the models (default DEFAULT_DIFFICULTY)
 * @param {any} settings  ui-settings.json: `advisor` 'opus' (default) | 'sonnet' | 'off'
 * @returns {Record<string, CrewAgent>}
 */
function crewAgents(space, settings) {
  /** @type {Record<string, CrewAgent>} */
  const out = {};
  WORKERS.forEach((what, i) => {
    out[`cc-worker-${i + 1}`] = { description: `Difficulty ${i + 1} of 5: ${what}.`, prompt: WORKER_PROMPT, ...levelOf(space, i + 1) };
  });
  for (const { id, level, ...texts } of SPECIALISTS) out[id] = { ...texts, ...levelOf(space, level) };
  const advisor = settings && settings.advisor;
  if (advisor !== 'off') out['cc-advisor'] = { ...ADVISOR, model: advisor === 'sonnet' ? 'sonnet' : 'opus' };
  return out;
}

/** The claude arguments for it (two words: `--agents` takes one value, so it cannot swallow the prompt). @param {any} space @param {any} settings @returns {string[]} */
function crewArgs(space, settings) {
  return ['--agents', JSON.stringify(crewAgents(space, settings))];
}

module.exports = { crewAgents, crewArgs };
