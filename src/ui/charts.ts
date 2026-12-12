/** The figure binders the module views share (plans/2026-12-08_21-49_hero-rig-workflow.md P3, taken from
 * site/processor-card.ts on 2026-12-09): a chart's dragged handle sets knobs, and charts measured or rendered through
 * the module redraw once the parameters rest. Each returns the update a view's `bind` returns, so a card and a rig
 * window redraw the same way.
 * Why measured and rendered views rather than curves computed in the page: a view then shows what the module does at
 * its settings (Vital's filters, the waveshapers), which a model of it would only approximate.
 * VERIFIED: e2e/docs.ts drives one control of each figure on its card; tests/site/response.test.ts and
 * tests/site/previews.test.ts check the measurements. */
import type { Processor } from '../processor.ts';
import { harmonics } from '../response.ts';
import { series } from './draw.ts';
import { draw as drawResponse, measure } from './response.ts';
import { drawTransfer, measureTransfer } from './transfer.ts';

export type Params = Record<string, number>;
export type Update = (params: Params) => void;

/** The rate the views measure and render at; their curves do not depend on it beyond the modules' own filters. */
export const RATE = 48_000;

/** defuss-shadcn's envelope runtime, which draws the charts (a peer of the views). */
export const envelope = () => (globalThis as { df$?: { shadcn?: { envelope?: { params(el: Element, p: object): void } } } }).df$?.shadcn?.envelope;

/** A chart's band as defuss-shadcn's filter chart reports it. */
export interface Band { id: string; label?: string; type: string; frequency: number; gain?: number; Q?: number; slope?: number; on?: boolean }

/** Calls `read` when the user drags a handle of one of the view's editable charts: the chart's parameters, the handle's
 * name ("high.gain") and the chart. */
export function onDrag(root: HTMLElement, read: (params: Record<string, unknown> & { bands?: Band[] }, handle: string, chart: HTMLElement) => void): void {
  for (const chart of root.querySelectorAll<HTMLElement>('.envelope:not([data-readonly])'))
    chart.addEventListener('envelope-change', (e) => {
      const d = (e as CustomEvent<{ handle: string | null; params: Record<string, unknown> }>).detail;
      if (d.handle !== null) read(d.params, String(d.handle), chart);
    });
}

/** Sets a chart's parameters, once defuss-shadcn has drawn it. */
export function chart(el: Element | null, params: object): void {
  if (el) envelope()?.params(el, params);
}

/** Runs `work` once the parameters rest for 60 ms; only the latest call draws (`fresh` says whether it still may). */
export function settled(work: (p: Params, fresh: () => boolean) => Promise<void>): Update {
  let timer = 0, ticket = 0;
  return (p) => {
    clearTimeout(timer);
    const mine = ++ticket;
    timer = setTimeout(() => void work(p, () => mine === ticket).catch(() => undefined), 60) as unknown as number;
  };
}

/** The module's own response measured from an impulse under the view's chart (data-measured-response): the chart's
 * curve, the browser's biquads, differs from a Vital filter's. Waits for the chart to be drawn (a window that opens
 * later draws it then). `map` turns the view's parameters into the measured module's. */
export function measured(root: HTMLElement, processor: Processor | (() => Promise<Processor>), map: (p: Params) => Params = (p) => p): Update {
  const view = root.querySelector<HTMLElement>('[data-measured-response]');
  let last: Params | null = null;
  const update = settled(async (p, fresh) => {
    if (!view) return;
    if (!view.querySelector('.envelope-svg')) { last = p; return; }
    const module = typeof processor === 'function' ? await processor() : processor;
    const response = await measure(module, map(p), RATE);
    if (fresh()) drawResponse(view, response);
  });
  // a chart drawn after the last update (its window opened) gets the measurement then
  if (view) new MutationObserver(() => { if (last && view.querySelector('.envelope-svg')) { const p = last; last = null; update(p); } }).observe(view, { childList: true });
  return update;
}

/** A waveshaper's transfer curve, measured from held levels through the module (transfer.ts). */
export function transferCurve(root: HTMLElement, processor: Processor, map: (p: Params) => Params = (p) => p): Update {
  const svg = root.querySelector<SVGSVGElement>('svg.dap-transfer');
  return settled(async (p, fresh) => {
    if (!svg) return;
    const curve = await measureTransfer(processor, map(p), RATE);
    if (fresh()) drawTransfer(svg, curve);
  });
}

/** A curve rendered through the module into the view's shape canvas (data-shape): `render` gives the lines, the range
 * and their names. */
export function shape(root: HTMLElement, render: (p: Params) => Promise<{ lines: Float32Array[]; lo: number; hi: number; names: string[] }>): Update {
  const canvas = root.querySelector<HTMLCanvasElement>('canvas[data-shape]');
  return settled(async (p, fresh) => {
    if (!canvas) return;
    const { lines, lo, hi, names } = await render(p);
    if (fresh()) series(canvas, lines, lo, hi, null, names);
  });
}

/** The harmonics the module adds (response.ts harmonics) written into the view's [data-harmonics] line: a 1 kHz (or
 * `hz`) sine at -6 dBFS, harmonics 2 to 5 in dB under the fundamental, those under -120 dB shown as a dash. */
export function harmonicsLine(root: HTMLElement, processor: Processor, hz = 1000): Update {
  const line = root.querySelector<HTMLElement>('[data-harmonics]');
  return settled(async (p, fresh) => {
    if (!line) return;
    const { fundamentalDb, harmonicsDb } = await harmonics(processor, p, { sampleRate: RATE, hz });
    const db = (v: number) => (v < -120 ? '–' : `${v.toFixed(1)} dB`);
    if (fresh()) line.textContent = `A ${hz / 1000} kHz sine at -6 dBFS comes out at ${fundamentalDb.toFixed(1)} dBFS; harmonics under it: ${harmonicsDb.map((v, k) => `H${k + 2} ${db(v)}`).join(', ')}`;
  });
}

/** A low or high pass, whose chart Q is in dB; a shelf, whose chart has no Q handle. */
export const cut = (type: string) => type === 'lowpass' || type === 'highpass';
export const shelf = (type: string) => type === 'lowshelf' || type === 'highshelf';

/** Several updates as one. */
export const all = (...updates: Update[]): Update => (p) => { for (const u of updates) u(p); };
