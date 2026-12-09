/** @jsxImportSource defuss */
/** The tempo tool's view: the range, the prior and a tacho of the tempo of the whole recording (moved from site/catalog.ts on 2026-12-09). Its host is site/tool-card.ts, which runs the tool and writes
 * the readouts. VERIFIED: e2e/docs.ts runs its card. */
import { detectTempo, TempoDetector } from '../../analysis/tempo_detect.ts';
import { series } from '../draw.ts';
import { OptionKnob, OptionSelect } from '../options.tsx';
import { readout, Tacho } from '../tacho.tsx';
import { show, tempoOptions, tempoView, type ToolHost, type ToolRun } from './live.ts';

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
/** Its live analysis (moved from site/tool-card.ts on 2026-12-09): the card's and a patch node's. */
export async function live(h: ToolHost): Promise<ToolRun> {
  const detector = await TempoDetector.open({ sampleRate: h.rate, ...tempoOptions(h.root) }), r = readout(h.root);
  let pushed = 0, shown = 0, open = true, last: Float32Array = new Float32Array(0);
  h.label('live: the onset envelope of the last 6 s');
  return {
    tick() {
      const block = h.read();
      if (block.length && open) { detector.push(block); pushed += block.length; }
      // The onset envelope of the last 6 s (600 frames), read on every frame: envelope(600) copies those alone. Read
      // whole four times a second, as before 2026-12-09, the screen lagged (the user's report).
      if (open) last = detector.envelope(600).onset;
      let peak = 1e-9;
      for (const v of last) peak = Math.max(peak, v);
      series(h.canvas, [last.map((v) => v / peak)], 0, 1, null, ['onset envelope']);
      // Fewer than two beats give no tempo: estimate every half second once 2 s have arrived.
      if (open && pushed >= 2 * h.rate && pushed - shown >= h.rate / 2) {
        shown = pushed;
        const tempo = detector.result();
        if (tempo.bpm) r.value('bpm', tempo.bpm);
        show(h.result, tempoView(tempo));
        h.say(`Live: ${(pushed / h.rate).toFixed(1)} s heard${tempo.bpm ? `, ${tempo.bpm.toFixed(1)} BPM` : ''}`);
      }
    },
    stop() { open = false; detector.finish(); },
  };
}
