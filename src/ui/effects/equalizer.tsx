/** @jsxImportSource defuss */
/** The equalizer's view (moved from site/catalog.ts and site/processor-card.ts on 2026-12-09): its three bands on a
 * filter chart over the module's own response, measured from an impulse, and tabs for one band's controls at a time;
 * a dragged handle sets its band's knobs and shows its tab. VERIFIED: e2e/docs.ts drives the chart and the tabs. */
import { equalizer } from '../../effects/equalizer.ts';
import { all, chart, cut, measured, onDrag, shelf } from '../charts.ts';
import type { SetParam } from '../pads.tsx';
import { Tabs } from '../tabs.tsx';
import { db, eqQ, eqResonance, hzNote, noteHz, undb } from '../units.ts';
import type { ViewContext } from '../bind.ts';

export const processor = equalizer;

const START = { bands: [{ id: 'low', label: 'Low', type: 'lowshelf', frequency: 82, Q: 0.5 }, { id: 'band', label: 'Band', type: 'peaking', frequency: 831, gain: 0, Q: 0.6 }, { id: 'high', label: 'High', type: 'highshelf', frequency: 2637, Q: 0.5 }] };

export const Figures = ({ id }: { id: string }) => [
  <div class="envelope" id={`env-${id}`} data-kind="filter" data-size="sm" data-measured-response aria-label="Equalizer response">
    <script type="application/json" class="envelope-source">{JSON.stringify(START)}</script>
  </div>,
  <Tabs label="Band to edit" titles={['Low', 'Mid', 'High']} />,
];

export function bind(root: HTMLElement, set: SetParam, view: ViewContext) {
  const env = root.querySelector('.envelope');
  onDrag(root, ({ bands = [] }, handle) => {
    for (const b of bands) {
      set(`${b.id}Cutoff`, hzNote(b.frequency));
      if (b.type !== 'highpass' && b.type !== 'lowpass' && b.type !== 'notch' && b.gain !== undefined) set(`${b.id}Gain`, b.gain);
      if (b.Q !== undefined && !shelf(b.type)) set(`${b.id}Resonance`, eqResonance(cut(b.type) ? undb(b.Q) : b.Q));
    }
    // the handle names its band and what moved ("high.gain")
    const tab = ({ low: 'Low', band: 'Mid', high: 'High' } as Record<string, string>)[handle.split('.')[0]!];
    if (tab) view.select(tab);
  });
  return all((p) => chart(env, { bands: [
    { id: 'low', label: 'Low', type: p.lowMode ? 'highpass' : 'lowshelf', frequency: noteHz(p.lowCutoff!), gain: p.lowGain, Q: p.lowMode ? db(eqQ(p.lowResonance!)) : eqQ(p.lowResonance!) },
    { id: 'band', label: 'Band', type: p.bandMode ? 'notch' : 'peaking', frequency: noteHz(p.bandCutoff!), gain: p.bandGain, Q: eqQ(p.bandResonance!) },
    { id: 'high', label: 'High', type: p.highMode ? 'lowpass' : 'highshelf', frequency: noteHz(p.highCutoff!), gain: p.highGain, Q: p.highMode ? db(eqQ(p.highResonance!)) : eqQ(p.highResonance!) },
  ] }), measured(root, equalizer));
}
