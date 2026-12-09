/** @jsxImportSource defuss */
/** The tempo tool's view: the range, the prior and a tacho of the tempo of the whole recording (moved from site/catalog.ts on 2026-12-09). Its host is site/tool-card.ts, which runs the tool and writes
 * the readouts. VERIFIED: e2e/docs.ts runs its card. */
import { detectTempo } from '../../analysis/tempo_detect.ts';
import { OptionKnob, OptionSelect } from '../options.tsx';
import { Tacho } from '../tacho.tsx';

export const tool = detectTempo;
export const Controls = ({ id }: { id: string }) => [
  <OptionSelect id={id} name="range" title="range" options={[['60-200', '60 to 200 BPM'], ['70-140', '70 to 140 BPM'], ['85-175', '85 to 175 BPM']]} selected="60-200" />,
  <OptionKnob id={id} name="prior" label="prior" format="number" unit="BPM" min={60} max={200} step={1} value={128} text="128 BPM" />,
];
export const Figures = () => (
  <div class="dap-tachos">
    <Tacho name="bpm" title="Tempo" attrs={{ 'data-format': 'number', 'data-unit': 'BPM', 'data-decimals': '1', 'data-ticks': '40', 'data-minor': '3', 'data-sweep': '240', 'data-rest': '40' }}
      meter={{ min: '40', max: '240', value: '40' }} caption="of the whole recording" />
  </div>
);
