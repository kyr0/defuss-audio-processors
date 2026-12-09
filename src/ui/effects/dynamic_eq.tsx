/** @jsxImportSource defuss */
/** The dynamic EQ's view, which the sidechain EQ shares (moved from site/catalog.ts and site/processor-card.ts on
 * 2026-12-09): its band at its static gain (solid) and with its whole range applied (dashed), the most the dynamics
 * move it, and tabs for the band, the dynamics and the detector. The static handle moves frequency, gain and Q; the
 * dynamic one the range (its gain less the static gain). VERIFIED: e2e/docs.ts drives the chart on its card. */
import { dynamicEq } from '../../effects/dynamic_eq.ts';
import { chart, onDrag } from '../charts.ts';
import type { SetParam } from '../pads.tsx';
import { Tabs } from '../tabs.tsx';
import type { ViewContext } from '../bind.ts';

export const processor = dynamicEq;

const TYPES = ['peaking', 'lowshelf', 'highshelf'];
const START = { bands: [{ id: 'eq', label: 'Static', type: 'peaking', frequency: 1000, gain: 0, Q: 1 }, { id: 'dyn', label: 'Dynamic', type: 'peaking', frequency: 1000, gain: -12, Q: 1 }] };

export const Figures = ({ id }: { id: string }) => [
  <figure class="dap-curve">
    <div class="envelope" id={`env-${id}`} data-kind="filter" data-size="sm" aria-label="Dynamic EQ band">
      <script type="application/json" class="envelope-source">{JSON.stringify(START)}</script>
    </div>
    <figcaption>The band at its static gain (solid) and with its whole range applied (dashed), the most the dynamics move it. Drag the static handle for frequency and gain, the dynamic one up or down for the range; the wheel over either sets Q</figcaption>
  </figure>,
  <Tabs label="Controls to edit" titles={['Band', 'Dynamics', 'Detector']} />,
];

export function bind(root: HTMLElement, set: SetParam, view: ViewContext) {
  const env = root.querySelector('.envelope');
  onDrag(root, ({ bands = [] }, handle) => {
    // frequency and Q are both curves'
    const id = handle.split('.')[0], b = bands.find((x) => x.id === id);
    if (!b) return;
    set('frequency', b.frequency);
    if (id === 'dyn') set('range', b.gain! - view.params().gain!);
    else if (b.gain !== undefined) set('gain', b.gain);
    if (b.type === 'peaking' && b.Q !== undefined) set('q', b.Q);
    view.select(id === 'dyn' ? 'Dynamics' : 'Band');
  });
  return (p: Record<string, number>) => {
    const type = TYPES[p.type!]!;
    chart(env, { bands: [{ id: 'eq', label: 'Static', type, frequency: p.frequency, gain: p.gain, Q: p.q }, { id: 'dyn', label: 'Dynamic', type, frequency: p.frequency, gain: p.gain! + p.range!, Q: p.q }] });
  };
}
