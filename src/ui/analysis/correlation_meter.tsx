/** @jsxImportSource defuss */
/** The correlation meter's view (moved from site/catalog.ts on 2026-12-09): left against right on a tacho and the
 * figures the host fills in. VERIFIED: e2e/docs.ts runs its card. */
import { correlationMeter } from '../../analysis/correlation_meter.ts';
import { readout, Stats, Tacho } from '../tacho.tsx';

export const processor = correlationMeter;
export const Figures = () => [
  <div class="dap-tachos">
    <Tacho name="correlation" title="Correlation" attrs={{ 'data-format': 'signed', 'data-decimals': '2', 'data-ticks': '0.5', 'data-minor': '4', 'data-sweep': '120', 'data-rest': '0' }}
      meter={{ min: '-1', max: '1', low: '0', high: '0.5', optimum: '1', value: '0' }} caption="left against right" />
  </div>,
  <Stats items={[['Correlation', 'correlation'], ['Balance', 'balance'], ['Side over mid', 'sideMid']]} />,
];
/** The newest frame of the meter's outputs (correlation, balance, side over mid). */
export function reading(root: HTMLElement, v: readonly number[]): void {
  const r = readout(root);
  r.value('correlation', v[0]!);
  r.stat('correlation', v[0]!.toFixed(2));
  r.stat('balance', `${v[1]!.toFixed(1)} dB`);
  r.stat('sideMid', `${v[2]!.toFixed(1)} dB`);
}
