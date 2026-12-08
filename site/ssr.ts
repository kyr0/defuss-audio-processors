/** Markup of a defuss component at build time (scripts/build-docs.ts renders the cards with it): defuss's server
 * renderer builds it in happy-dom, then it is serialized. One window serves every call, since a new one per card costs
 * a happy-dom start. VERIFIED: the P1 migration check of plans/2026-12-08_21-49_hero-rig-workflow.md compared every card
 * rendered this way with the string builder before it. */
import { getBrowserGlobals, renderSync, renderToString } from 'defuss/server';

let globals: ReturnType<typeof getBrowserGlobals> | null = null;

export function html(vnode: unknown): string {
  if (vnode === null || vnode === undefined || vnode === false) return '';
  globals ??= getBrowserGlobals();
  const host = globals.document.createElement('div');
  renderSync(vnode as never, host as never, { browserGlobals: globals } as never);
  // the serializer writes XML: inline SVG gets its namespace, which HTML implies
  return [...host.childNodes].map((n) => renderToString(n as never)).join('').replaceAll(' xmlns="http://www.w3.org/2000/svg"', '');
}
