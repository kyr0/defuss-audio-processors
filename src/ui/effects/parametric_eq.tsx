/** @jsxImportSource defuss */
/** The parametric EQ's view (moved from site/catalog.ts and site/processor-card.ts on 2026-12-09): its eight bands on
 * a filter chart over the module's own response, measured from an impulse, and a tab per band; a dragged handle sets
 * its band's knobs and shows its tab. VERIFIED: e2e/docs.ts drives the chart on its card. */
import { parametricEq } from '../../effects/parametric_eq.ts';
import { all, chart, cut, measured, onDrag, shelf } from '../charts.ts';
import type { SetParam } from '../pads.tsx';
import { Tabs } from '../tabs.tsx';
import { db, undb } from '../units.ts';
import type { ViewContext } from '../bind.ts';

export const processor = parametricEq;

const TYPES = ['peaking', 'peaking', 'lowshelf', 'highshelf', 'highpass', 'lowpass', 'notch', 'bandpass'];
const START = { bands: Array.from({ length: 8 }, (_, k) => ({ id: `b${k + 1}`, label: `Band ${k + 1}`, type: 'peaking', frequency: 100 * 2 ** k, gain: 0, Q: 0.7071, on: false })) };

export const Figures = ({ id }: { id: string }) => [
  <figure class="dap-curve">
    <div class="envelope" id={`env-${id}`} data-kind="filter" data-measured-response aria-label="Equalizer response">
      <script type="application/json" class="envelope-source">{JSON.stringify(START)}</script>
    </div>
    <figcaption>The equalizer's own response, measured from an impulse; a handle per band: drag for frequency and gain, the wheel sets Q</figcaption>
  </figure>,
  <Tabs label="Band to edit" titles={Array.from({ length: 8 }, (_, k) => `Band ${k + 1}`)} />,
];

export function bind(root: HTMLElement, set: SetParam, view: ViewContext) {
  const env = root.querySelector('.envelope');
  onDrag(root, ({ bands = [] }, handle) => {
    for (const b of bands) {
      set(`${b.id}Frequency`, b.frequency);
      if ((b.type === 'peaking' || shelf(b.type)) && b.gain !== undefined) set(`${b.id}Gain`, b.gain);
      if (b.Q !== undefined && !shelf(b.type)) set(`${b.id}Q`, cut(b.type) ? undb(b.Q) : b.Q);
    }
    const k = /^b([1-8])/.exec(handle)?.[1];
    if (k) view.select(`Band ${k}`);
  });
  return all((p) => chart(env, { bands: Array.from({ length: 8 }, (_, k) => {
    const b = `b${k + 1}`, type = TYPES[p[`${b}Type`]!]!, q = p[`${b}Q`]!;
    return { id: b, label: `Band ${k + 1}`, type, frequency: p[`${b}Frequency`], gain: p[`${b}Gain`], Q: cut(type) ? db(q) : q, slope: 12 * (p[`${b}Slope`]! + 1), on: p[`${b}Type`]! > 0 };
  }) }), measured(root, parametricEq));
}
