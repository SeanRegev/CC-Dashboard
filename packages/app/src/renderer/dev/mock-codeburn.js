// @ts-check
'use strict';
/**
 * Mock `codeburn.suggestions` / `codeburn.dismiss` (contract v7) for the dev mock core (screenshots, e2e).
 * Nothing by default, so no other test sees a pop-up. Seed: startMockCore({ codeburn: [suggestion, ...] }); tests can
 * change `mock.codeburn.list`, and read what was dismissed in `mock.codeburn.snoozed` / `.dismissed`.
 */

/**
 * @param {{fail: (code:string, message:string) => Error, ERRORS: any, list?: any[], delayMs?: number}} ctx
 */
function codeburnMethods(ctx) {
  const cb = { list: ctx.list || [], snoozed: new Set(), dismissed: new Set(), delayMs: ctx.delayMs || 0 };
  /** @type {Record<string, (p:any) => any>} */
  const methods = {
    'codeburn.suggestions': async () => {
      if (cb.delayMs) await new Promise((r) => setTimeout(r, cb.delayMs));
      return cb.list.filter((s) => !cb.snoozed.has(s.id) && !cb.dismissed.has(s.id));
    },
    'codeburn.dismiss': (p) => {
      if (!p || typeof p.id !== 'string' || !p.id) throw ctx.fail(ctx.ERRORS.BAD_REQUEST, 'codeburn.dismiss needs an id');
      (p.forever === true ? cb.dismissed : cb.snoozed).add(p.id);
      return true;
    },
  };
  return { methods, codeburn: cb };
}

module.exports = { codeburnMethods };
