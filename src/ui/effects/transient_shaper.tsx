/** @jsxImportSource defuss */
/** The transient shaper's view: a drum hit before and after it, rendered through the module (moved from site/catalog.ts and site/processor-card.ts on 2026-12-09). VERIFIED: tests/site/previews.test.ts
 * checks the rendering; e2e/docs.ts runs its card. */
import { transientShaper } from '../../effects/transient_shaper.ts';
import { RATE, shape } from '../charts.ts';
import { transientHit } from '../previews.ts';

export const processor = transientShaper;
export const Figures = () => (
  <figure class="dap-curve">
    <canvas class="dap-shape" data-shape aria-hidden="true"></canvas>
    <figcaption>A drum hit's level before (input) and after (output) the shaper at the current settings, peaks per 5 ms from -48 dB: attack lifts or cuts the start, sustain the tail</figcaption>
  </figure>
);

export const bind = (root: HTMLElement) => shape(root, async (p) => { const [x, y] = await transientHit(transientShaper, p, RATE); return { lines: [x, y], lo: -48, hi: Math.max(0, ...y), names: ['input', 'output'] }; });
