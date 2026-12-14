/** @jsxImportSource defuss */
/** The arpeggiator's view (moved from site/catalog.ts and site/processor-card.ts on 2026-12-09): the first two seconds
 * of its values at the current settings, rendered through the module. VERIFIED: e2e/docs.ts runs its card. */
import { arp } from '../../producers/arp.ts';
import type { Processor } from '../../processor.ts';
import { RATE, shape } from '../charts.ts';

export const processor = arp;

/** The values of the first two seconds, every 24th, between the range's ends, or the values played where a key or an
 * octave moves them past those. */
const values = (module: Processor) => async (p: Record<string, number>) => {
  const [v] = await module.render({ sampleRate: RATE, frames: 2 * RATE, params: p });
  const line = v!.filter((_, i) => i % 24 === 0);
  const lo = Math.min(p.from!, p.to!, ...line), hi = Math.max(p.from!, p.to!, ...line), pad = Math.max(0.5, (hi - lo) * 0.08);
  return { lines: [line], lo: lo - pad, hi: hi + pad, names: ['value'] };
};

export const Figures = () => (
  <figure class="dap-curve">
    <canvas class="dap-shape" data-shape aria-hidden="true"></canvas>
    <figcaption>The first two seconds of the values at the current settings, rendered through the module: one value of the range per step</figcaption>
  </figure>
);
export const bind = (root: HTMLElement) => shape(root, values(arp));
