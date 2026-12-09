/** @jsxImportSource defuss */
/** The peak meter's view (moved from site/catalog.ts on 2026-12-09): a tacho per channel, which the host sets from
 * the module's readings. VERIFIED: e2e/docs.ts runs its card. */
import { peakMeter } from '../../utilities/peak_meter.ts';
import { readout, Vu } from '../tacho.tsx';
import { db } from '../units.ts';

export const processor = peakMeter;
export const Figures = () => <div class="dap-tachos"><Vu name="peakL" title="Peak L" /><Vu name="peakR" title="Peak R" /></div>;
/** The newest frame of the meter's outputs (peak, RMS and held peak, left and right) on its figures. */
export function reading(root: HTMLElement, v: readonly number[]): void {
  const r = readout(root);
  r.value('peakL', Math.max(-60, db(v[0]!)));
  r.value('peakR', Math.max(-60, db(v[1]!)));
  r.caption('peakL', `RMS ${db(v[2]!).toFixed(1)}, held ${db(v[4]!).toFixed(1)} dB`);
  r.caption('peakR', `RMS ${db(v[3]!).toFixed(1)}, held ${db(v[5]!).toFixed(1)} dB`);
}
