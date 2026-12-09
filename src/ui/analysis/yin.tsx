/** @jsxImportSource defuss */
/** YIN's view (moved from site/catalog.ts on 2026-12-09): a tuner, cents off the nearest note, which the host sets
 * from the module's readings. VERIFIED: e2e/docs.ts runs its card. */
import { yin } from '../../analysis/yin.ts';
import { readout, Tacho } from '../tacho.tsx';

export const processor = yin;
export const Figures = () => <div class="dap-tachos"><Tacho name="tuner" title="-" attrs={{ 'data-format': 'signed', 'data-ticks': '25', 'data-minor': '4', 'data-sweep': '120' }} meter={{ min: '-50', max: '50', low: '-5', high: '5', optimum: '0', value: '0' }} caption="confidence" /></div>;
/** The newest frame of the module's outputs (pitch in Hz, confidence): the tuner moves while the pitch is sure. */
export function reading(root: HTMLElement, v: readonly number[]): void {
  const r = readout(root), sure = v[1]! >= 0.5 && v[0]! > 0;
  r.tune('tuner', sure ? v[0]! : null);
  if (sure) r.caption('tuner', `${v[0]!.toFixed(1)} Hz, confidence ${v[1]!.toFixed(2)}`);
}
