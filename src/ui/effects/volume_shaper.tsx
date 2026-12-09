/** @jsxImportSource defuss */
/** The volume shaper's view: two cycles of its gain, rendered through the module (moved from site/catalog.ts and site/processor-card.ts on 2026-12-09). VERIFIED: tests/site/previews.test.ts
 * checks the rendering; e2e/docs.ts runs its card. */
import { volumeShaper } from '../../effects/volume_shaper.ts';
import { RATE, shape } from '../charts.ts';
import { shaperCurve } from '../previews.ts';

export const processor = volumeShaper;
export const Figures = () => (
  <figure class="dap-curve">
    <canvas class="dap-shape" data-shape aria-hidden="true"></canvas>
    <figcaption>Two cycles of the gain at the current settings, rendered through the module from a constant input: the level falls to 1 - depth where the curve is low, and edge softens every step</figcaption>
  </figure>
);

export const bind = (root: HTMLElement) => shape(root, async (p) => ({ lines: [await shaperCurve(volumeShaper, p, RATE)], lo: 0, hi: 1, names: ['gain'] }));
