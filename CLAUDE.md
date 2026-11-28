# CC-Dashboard: working rules

Read `docs/ARCHITECTURE.md` first (and the current milestone's plan, e.g. `docs/M5.md`: who owns which files). The contract between the core and the app is `packages/shared/protocol.js`.

## Research before you edit (always)

- **Read a file before you edit it.** Read the part you change and enough around it to know what it does. Never edit from memory or from a guess about its contents.
- **Before you change a function, find every caller** and check that each one still works with the change. Use CodeGraph (`codegraph_explore`, or `codegraph explore "<name>"` in the shell): it returns the function's source together with its callers and what depends on it. If CodeGraph is not available, Grep for the name across `packages/` and `tests/`.
- **Use CodeGraph first** to find and understand code; it is indexed to save tokens. Use Read and Grep for what it does not index (JSON, Markdown, CSS) or to confirm one detail. Source that `codegraph_explore` returns counts as read.
- Changing a shape (a function's parameters or return value, an event, a stored file) means updating every place that uses it in the same change, with tests.

- Plain JavaScript, `// @ts-check` + JSDoc. CommonJS in `packages/core` and the Electron main process; ES modules in the renderer. No bundler, no TypeScript build.
- Windows is the first target. Never hard-code `/` paths, `bash`, `/tmp` or POSIX-only calls; use `path`, `os.tmpdir()`, `process.platform` checks. Spawning `claude` must work with `claude.exe` / `claude.cmd`.
- Do not change `packages/shared/protocol.js` on your own. If the contract is missing something, write it down in your final report and work around it.
- Tests use Node's built-in runner (`node --test`). Use `tests/fake-claude.js` via `CC_CLAUDE`, and `CC_HOME=<temp dir>` so tests never touch real files. Never call the real Claude in tests.
- Every new behaviour gets a test. `npm test` must pass before you finish.
- Keep commits small, with clear messages. Do not push; the lead merges.
