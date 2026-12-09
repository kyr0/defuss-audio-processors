/** @jsxImportSource defuss */
/** The loudness meter's view (moved from site/catalog.ts on 2026-12-09): momentary and short-term tachos and the
 * figures the host fills in from the module's readings. VERIFIED: e2e/docs.ts runs its card. */
import { loudnessMeter } from '../../analysis/loudness_meter.ts';
import { readout, Stats, Tacho } from '../tacho.tsx';

export const processor = loudnessMeter;
export const Figures = () => [
  <div class="dap-tachos">
    <Tacho name="momentary" title="Momentary" attrs={{ 'data-format': 'number', 'data-unit': 'LUFS', 'data-decimals': '1', 'data-ticks': '10', 'data-rest': '-60', 'data-sweep': '90' }} meter={{ min: '-60', max: '0', low: '-23', high: '-9', optimum: '-16', value: '-60' }} />
    <Tacho name="shortTerm" title="Short-term" attrs={{ 'data-format': 'number', 'data-unit': 'LUFS', 'data-decimals': '1', 'data-ticks': '10', 'data-rest': '-60', 'data-sweep': '90' }} meter={{ min: '-60', max: '0', low: '-23', high: '-9', optimum: '-16', value: '-60' }} />
  </div>,
  <Stats items={[['Integrated', 'integrated'], ['Range', 'range'], ['True peak', 'truePeak'], ['Max momentary', 'maxMomentary']]} />,
];
/** The newest frame of the meter's outputs (momentary, short-term, integrated, range, true peak, max momentary). */
export function reading(root: HTMLElement, v: readonly number[]): void {
  const r = readout(root), lufs = (x: number) => (x <= -119 ? '-' : `${x.toFixed(1)}`);
  r.value('momentary', Math.max(-60, v[0]!));
  r.value('shortTerm', Math.max(-60, v[1]!));
  r.stat('integrated', `${lufs(v[2]!)} LUFS`);
  r.stat('range', `${v[3]!.toFixed(1)} LU`);
  r.stat('truePeak', `${lufs(v[4]!)} dBTP`);
  r.stat('maxMomentary', `${lufs(v[5]!)} LUFS`);
}
