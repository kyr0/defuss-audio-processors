/** @jsxImportSource defuss */
/** The loudness meter's view (moved from site/catalog.ts on 2026-12-09): momentary and short-term tachos and the
 * figures the host fills in from the module's readings. VERIFIED: e2e/docs.ts runs its card. */
import { loudnessMeter } from '../../analysis/loudness_meter.ts';
import { Stats, Tacho } from '../tacho.tsx';

export const processor = loudnessMeter;
export const Figures = () => [
  <div class="dap-tachos">
    <Tacho name="momentary" title="Momentary" attrs={{ 'data-format': 'number', 'data-unit': 'LUFS', 'data-decimals': '1', 'data-ticks': '10', 'data-rest': '-60', 'data-sweep': '90' }} meter={{ min: '-60', max: '0', low: '-23', high: '-9', optimum: '-16', value: '-60' }} />
    <Tacho name="shortTerm" title="Short-term" attrs={{ 'data-format': 'number', 'data-unit': 'LUFS', 'data-decimals': '1', 'data-ticks': '10', 'data-rest': '-60', 'data-sweep': '90' }} meter={{ min: '-60', max: '0', low: '-23', high: '-9', optimum: '-16', value: '-60' }} />
  </div>,
  <Stats items={[['Integrated', 'integrated'], ['Range', 'range'], ['True peak', 'truePeak'], ['Max momentary', 'maxMomentary']]} />,
];
