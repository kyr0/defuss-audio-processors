/** @jsxImportSource defuss */
/** Tape stop's view: the tape speed through a stop and a start, rendered through the module (moved from site/catalog.ts and site/processor-card.ts on 2026-12-09). VERIFIED: tests/site/previews.test.ts
 * checks the rendering; e2e/docs.ts runs its card. */
import { tapeStop } from '../../effects/tape_stop.ts';
import { RATE, shape } from '../charts.ts';
import { tapeSpeed } from '../previews.ts';

export const processor = tapeStop;
export const Figures = () => (
  <figure class="dap-curve">
    <canvas class="dap-shape" data-shape aria-hidden="true"></canvas>
    <figcaption>The tape speed through a stop and a start at the current settings, rendered from a constant input, whose level follows the speed: stop time and curve shape the fall, start time the rise</figcaption>
  </figure>
);

export const bind = (root: HTMLElement) => shape(root, async (p) => ({ lines: [await tapeSpeed(tapeStop, p, RATE)], lo: 0, hi: 1, names: ['tape speed'] }));
