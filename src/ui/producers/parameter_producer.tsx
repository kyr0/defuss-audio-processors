/** @jsxImportSource defuss */
/** The parameter producer's view (moved from site/catalog.ts and site/processor-card.ts on 2026-12-09): the first two
 * seconds of its values while it steps (modulationType 0), and the envelope points editor (points.ts) while it follows
 * points (modulationType 1). VERIFIED: tests/site/points.test.ts; e2e/docs.ts drags a point on its card. */
import { parameterProducer } from '../../producers/parameter_producer.ts';
import type { Processor } from '../../processor.ts';
import { all, RATE, shape } from '../charts.ts';
import { Raw } from '../module-view.tsx';
import { bindPoints, pointsMarkup } from '../points.ts';

export const processor = parameterProducer;

/** The values of the first two seconds, every 24th, between the range's ends. */
const values = (module: Processor) => async (p: Record<string, number>) => {
  const [v] = await module.render({ sampleRate: RATE, frames: 2 * RATE, params: p });
  const lo = Math.min(p.from!, p.to!), hi = Math.max(p.from!, p.to!), pad = Math.max(0.5, (hi - lo) * 0.08);
  return { lines: [v!.filter((_, i) => i % 24 === 0)], lo: lo - pad, hi: hi + pad, names: ['value'] };
};

const DEFAULTS = Object.fromEntries(parameterProducer.spec.params.map((q) => [q.name, q.default]));

export const Figures = () => [
  <figure class="dap-curve" data-when="modulationType=0">
    <canvas class="dap-shape" data-shape aria-hidden="true"></canvas>
    <figcaption>The first two seconds of the values at the current settings, rendered through the module: one value of the range per step</figcaption>
  </figure>,
  <Raw html={pointsMarkup(DEFAULTS)} />,
];
export const bind = (root: HTMLElement) => all(shape(root, values(parameterProducer)), bindPoints(root));
