/** @jsxImportSource defuss */
/** The synth_lfo view (moved from site/catalog.ts and site/processor-card.ts on 2026-12-09): the first two seconds of its
 * output after a note starts, both channels, rendered through the module (every 24th sample drawn).
 * VERIFIED: e2e/docs.ts runs its card. */
import { synthLfo } from '../../modulators/synth_lfo.ts';
import { RATE, shape } from '../charts.ts';

export const processor = synthLfo;
export const Figures = () => (
  <figure class="dap-curve">
    <canvas class="dap-shape" data-shape aria-hidden="true"></canvas>
    <figcaption>The first two seconds of the output after a note starts, both channels, rendered at the current settings</figcaption>
  </figure>
);
export const bind = (root: HTMLElement) => shape(root, async (p) => {
  const out = await synthLfo.render({ sampleRate: RATE, frames: 2 * RATE, params: p, events: [{ frame: 0, param: 'gate', value: 1 }] });
  const lines = out.map((c) => c.filter((_, i) => i % 24 === 0));
  return { lines, lo: Math.min(0, ...lines.map((l) => Math.min(...l))), hi: Math.max(1, ...lines.map((l) => Math.max(...l))), names: ['left', 'right'] };
});
