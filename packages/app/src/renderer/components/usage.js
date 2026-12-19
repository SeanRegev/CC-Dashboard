// @ts-check
/**
 * Usage pieces shown outside the Usage view (contract v4). Owner: track B (M4).
 * app.js (lead) mounts them; this file decides what they show.
 *
 *   usageMeter(ctx)     top bar: two coloured gauges, 5h and week (null while no limits are known)
 *   contextGauge(usage) pane footer: the context bar + its text ("98k / 1M (10%)")
 *   limitWarning(ctx, provider)  New agent dialog: a warning when that tool's 5-hour limit is at 90% or more (else null)
 *
 * ctx.usage() is the latest Usage (protocol.js), or null before the first usage.get.
 */
import { h } from '../dom.js';
import { gaugeLevel } from '../logic.js';
import { providerBadge } from '../providers.js';
import { planShown } from './tools.js';
import { openUsageSection } from '../views/usage.js';
import { contextInfo, meterModel, limitWarningText, nextResetDelay } from './usage-logic.js';

/** The one timer that redraws the meter when a window's reset time passes (M5 D: not only on the next render). */
let resetTimer = 0;

/** @param {import('../context.js').ViewContext} ctx @returns {(id:string)=>string|undefined} */
function nameLookup(ctx) {
  return (id) => {
    const e = ctx.state().entries.get(id);
    return e ? e.agent.name : undefined;
  };
}

/**
 * Top bar: two gauges ("5h ▰▰▰▱▱ 62% · 16:20", "Week ▰▱▱▱▱ 31%"), each coloured by its own percentage.
 * Null while no limits are known. A click opens Dashboards at its Usage section.
 * @param {import('../context.js').ViewContext} ctx @returns {HTMLElement|null}
 */
export function usageMeter(ctx) {
  clearTimeout(resetTimer);
  const delay = nextResetDelay(ctx.usage(), Date.now());
  if (delay !== null) {
    resetTimer = setTimeout(() => {
      // swap the element in place (the bar may have been rebuilt meanwhile, which redrew it anyway)
      const old = document.getElementById('usage-meter');
      const next = usageMeter(ctx);
      if (old && next) old.replaceWith(next);
      else if (old) old.remove();
    }, delay);
  }
  const u = ctx.usage();
  const m = planShown('claude') ? meterModel(u, Date.now(), nameLookup(ctx)) : null;
  const cx = meterModel(u && u.codexLimits && planShown('codex') ? { limits: u.codexLimits } : null, Date.now(), nameLookup(ctx), 'Codex');
  if (m && cx) return bothPlans(ctx, m, cx);
  const one = m || cx;
  if (!one) return null;
  return h('button', {
    type: 'button', class: `usage-meter lvl-${one.level}`, id: 'usage-meter', title: one.title, 'aria-label': `${one.title}: ${one.text}`, dataset: { plan: m ? 'claude' : 'codex' },
    onclick: () => openUsageSection(ctx),
  }, m ? null : providerBadge({ provider: 'codex' }), ...one.gauges.map((g) => h('span', { class: `ug ug-${g.level}`, dataset: { win: g.key, level: g.level } },
    // inline children with real spaces between them, so the text reads "5h 62% · 16:20" (innerText, screen readers)
    h('span', { class: 'ug-label' }, g.label), ' ',
    h('span', { class: 'ug-bar', 'aria-hidden': 'true' }, h('span', { class: 'ug-fill', style: { width: `${g.pct}%` } })),
    h('span', { class: 'ug-pct' }, g.text),
    g.resetText ? h('span', { class: 'ug-reset' }, ` · ${g.resetText}`) : null)));
}

/**
 * Both limits are known: both plans, each after its tool's icon. Percentages without bars, to fit the top bar.
 * @param {import('../context.js').ViewContext} ctx @param {NonNullable<ReturnType<typeof meterModel>>} claude @param {NonNullable<ReturnType<typeof meterModel>>} codex
 */
function bothPlans(ctx, claude, codex) {
  const part = (/** @type {string} */ provider, /** @type {NonNullable<ReturnType<typeof meterModel>>} */ m) => h('span', { class: 'ug-plan', title: `${m.title}: ${m.text}`, dataset: { plan: provider } },
    providerBadge({ provider }),
    ...m.gauges.map((g) => h('span', { class: `ug ug-${g.level}`, dataset: { win: g.key, level: g.level } },
      h('span', { class: 'ug-label' }, g.label), ' ', h('span', { class: 'ug-dot', 'aria-hidden': 'true' }), h('span', { class: 'ug-pct' }, g.text))));
  const label = [claude, codex].map((m) => `${m.title}: ${m.text}`).join('. ');
  return h('button', { type: 'button', class: 'usage-meter', id: 'usage-meter', 'aria-label': label, onclick: () => openUsageSection(ctx) },
    part('claude', claude), part('codex', codex));
}

/**
 * Context gauge pieces shared by the pane footer, grid tiles and board cards.
 * @param {any} usage AgentUsage
 * @returns {{pct:number, text:string, title:string, level:string, estimate:boolean}}
 */
export function gaugeData(usage) {
  const c = contextInfo(usage);
  return { ...c, level: gaugeLevel(c.pct) };
}

/** @param {any} usage AgentUsage @returns {HTMLElement} */
export function contextGauge(usage) {
  const g = gaugeData(usage);
  return h('span', { class: 'foot-item gauge', title: g.title },
    h('span', { class: 'gauge-label' }, 'Context'),
    h('span', { class: `gauge-bar lvl-${g.level}` }, h('span', { class: 'gauge-fill', style: { width: `${g.pct}%` } })),
    h('span', { class: 'gauge-pct gauge-text' }, g.text));
}

/** @param {import('../context.js').ViewContext} ctx @param {string} provider the tool picked in the dialog @returns {HTMLElement|null} */
export function limitWarning(ctx, provider) {
  const text = limitWarningText(ctx.usage(), Date.now(), provider);
  if (!text) return null;
  return h('div', { class: 'limit-warning', role: 'alert' }, h('span', { class: 'limit-warning-mark', 'aria-hidden': 'true' }, '!'), h('span', { class: 'limit-warning-text' }, text));
}
