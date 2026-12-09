/** @jsxImportSource defuss */
/** The view the Vital filters share (svf, ladder, diode, dirty, Sallen-Key, phaser and comb; moved from site/catalog.ts
 * and site/processor-card.ts on 2026-12-09): the filter's own response, measured from a quiet impulse, under one handle
 * for the cutoff (left and right) and the resonance (up and down).
 * Why measured rather than the chart's own curve: the chart draws the browser's biquads, and a Vital filter's drive and
 * shape differ from them. VERIFIED: e2e/docs.ts drags the handle on the filter cards; tests/site/response.test.ts. */
import type { Processor } from '../../processor.ts';
import { all, chart, measured, onDrag, type Update } from '../charts.ts';
import type { SetParam } from '../pads.tsx';
import { dbResonance, hzNote, noteHz, resonanceDb } from '../units.ts';

const START = { bands: [{ id: 'f', label: 'Cutoff', type: 'lowpass', frequency: 261.6, Q: 10.5, slope: 12 }] };

export const Figures = ({ id }: { id: string }) => (
  <figure class="dap-curve">
    <div class="envelope" id={`env-${id}`} data-kind="filter" data-size="sm" data-measured-response aria-label="Filter response">
      <script type="application/json" class="envelope-source">{JSON.stringify(START)}</script>
    </div>
    <figcaption>The filter's own response, measured from a quiet impulse, so drive shows only as its tone; drag the handle: left and right for the cutoff, up and down for the resonance</figcaption>
  </figure>
);

/** `note`: the filter takes its cutoff as a MIDI note (the phaser filter), not in Hz. */
export function bindVital(root: HTMLElement, set: SetParam, processor: Processor, note = false): Update {
  const env = root.querySelector('.envelope');
  onDrag(root, ({ bands = [] }) => {
    const b = bands[0];
    if (!b) return;
    set('cutoff', note ? hzNote(b.frequency) : b.frequency);
    if (b.Q !== undefined) set('resonance', dbResonance(b.Q));
  });
  return all(
    (p) => chart(env, { bands: [{ id: 'f', label: 'Cutoff', type: 'lowpass', frequency: note ? noteHz(p.cutoff!) : p.cutoff, Q: resonanceDb(p.resonance!), slope: 12 }] }),
    measured(root, processor),
  );
}
