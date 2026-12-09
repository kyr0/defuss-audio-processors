/** @jsxImportSource defuss */
/** The trapezoidal SVF's view (moved from site/catalog.ts and site/processor-card.ts on 2026-12-09): its mode's
 * filter on a chart whose handle sets the cutoff, the gain and Q. VERIFIED: e2e/docs.ts drives the chart on its card. */
import { trapezoidalSvf } from '../../filters/trapezoidal_svf.ts';
import { chart, cut, onDrag } from '../charts.ts';
import type { SetParam } from '../pads.tsx';
import { db, undb } from '../units.ts';

export const processor = trapezoidalSvf;

const TYPES = ['lowpass', 'highpass', 'bandpass', 'notch', 'allpass', 'peaking', 'lowshelf', 'highshelf'];
const START = { bands: [{ id: 'f', type: 'lowpass', frequency: 1000, Q: 0 }] };

export const Figures = ({ id }: { id: string }) => (
  <div class="envelope" id={`env-${id}`} data-kind="filter" data-size="sm" aria-label="Filter response">
    <script type="application/json" class="envelope-source">{JSON.stringify(START)}</script>
  </div>
);

export function bind(root: HTMLElement, set: SetParam) {
  const env = root.querySelector('.envelope');
  onDrag(root, ({ bands = [] }) => {
    const b = bands[0];
    if (!b) return;
    set('cutoff', b.frequency);
    if (b.gain !== undefined) set('gain', b.gain);
    if (b.Q !== undefined) set('q', cut(b.type) ? undb(b.Q) : b.Q);
  });
  return (p: Record<string, number>) => { const type = TYPES[p.mode!]!; chart(env, { bands: [{ id: 'f', type, frequency: p.cutoff, Q: cut(type) ? db(p.q!) : p.q, gain: p.gain }] }); };
}
