/** @jsxImportSource defuss */
/** The tap tool's view: a tacho of the tempo from the taps (moved from site/catalog.ts on 2026-12-09). Its host is site/tool-card.ts, which runs the tool and writes
 * the readouts. VERIFIED: e2e/docs.ts runs its card. */
import { TapDetector } from '../../analysis/tapping.ts';
import { Tacho } from '../tacho.tsx';

export const tool = TapDetector;
export const Figures = () => (
  <div class="dap-tachos">
    <Tacho name="bpm" title="Tempo" attrs={{ 'data-format': 'number', 'data-unit': 'BPM', 'data-ticks': '40', 'data-minor': '3', 'data-sweep': '240', 'data-rest': '40' }}
      meter={{ min: '40', max: '240', value: '40' }} caption="from the taps" />
  </div>
);
