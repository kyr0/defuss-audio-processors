/** @jsxImportSource defuss */
/** The interpolator's view (moved from site/catalog.ts and site/processor-card.ts on 2026-12-09): one glide from a
 * value to the next on an ADSR chart, its attack the time and the attack's bend the curve.
 * VERIFIED: e2e/docs.ts drives the chart on its card. */
import { interpolator } from '../../modulators/interpolator.ts';
import { chart, onDrag } from '../charts.ts';
import type { SetParam } from '../pads.tsx';

export const processor = interpolator;

const START = { attack: 0.5, decay: 0, sustain: 1, release: 0, attackCurve: 0 };

export const Figures = ({ id }: { id: string }) => (
  <figure class="dap-curve">
    <div class="envelope" id={`env-${id}`} data-kind="adsr" data-size="sm" data-length="1" aria-label="Glide curve">
      <script type="application/json" class="envelope-source">{JSON.stringify(START)}</script>
    </div>
    <figcaption>One glide from a value to the next: drag the handle left and right for the time, the curve handle up and down for its shape</figcaption>
  </figure>
);

export function bind(root: HTMLElement, set: SetParam) {
  const env = root.querySelector('.envelope');
  onDrag(root, (params) => {
    if (typeof params.attack === 'number') set('time', params.attack);
    if (typeof params.attackCurve === 'number') set('curve', params.attackCurve);
  });
  // the rest of the ADSR stays flat at the target
  return (p: Record<string, number>) => chart(env, { attack: Math.max(1e-4, p.time!), decay: 0, sustain: 1, release: 0, attackCurve: p.curve });
}
