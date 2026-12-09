/** @jsxImportSource defuss */
/** The tap tool's view: a tacho of the tempo from the taps (moved from site/catalog.ts on 2026-12-09). Its host is site/tool-card.ts, which runs the tool and writes
 * the readouts. VERIFIED: e2e/docs.ts runs its card. */
import { estimatePulse, TapDetector, type Tap } from '../../analysis/tapping.ts';
import { series } from '../draw.ts';
import { readout, Tacho } from '../tacho.tsx';
import { roomProfile, type ToolHost, type ToolRun } from './live.ts';

export const tool = TapDetector;
export const Figures = () => (
  <div class="dap-tachos">
    <Tacho name="bpm" title="Tempo" attrs={{ 'data-format': 'number', 'data-unit': 'BPM', 'data-ticks': '40', 'data-minor': '3', 'data-sweep': '240', 'data-rest': '40' }}
      meter={{ min: '40', max: '240', value: '40' }} caption="from the taps" />
  </div>
);
/** Its live analysis (moved from site/tool-card.ts on 2026-12-09): the card's and a patch node's. */
export async function live(h: ToolHost): Promise<ToolRun> {
  const detector = await TapDetector.open(await roomProfile(h.rate)), taps: Tap[] = [], flashes: { frame: number }[] = [], r = readout(h.root);
  let total = 0;
  h.label('live: taps of the last 3 s (newest at the right)');
  return {
    tick() {
      const block = h.read();
      total += block.length;
      if (block.length) for (const tap of detector.push(block)) { taps.push(tap); flashes.push({ frame: tap.frame }); }
      while (taps.length > 32) taps.shift();
      const pulse = estimatePulse(taps.map((k) => k.time));
      if (pulse.candidates[0]) r.value('bpm', pulse.candidates[0].bpm);
      const window = 3 * h.rate, marks = flashes.filter((f) => f.frame > total - window).map((f) => 1 - (total - f.frame) / window);
      series(h.canvas, [], 0, 1, null);
      const { width: w, height: hh } = h.canvas, c = h.canvas.getContext('2d')!;
      for (const m of marks) { c.fillStyle = 'oklch(0.72 0.24 340)'; c.fillRect(m * w - 2, 0, 4, hh); }
      h.say(`Live: ${flashes.length} taps${pulse.candidates[0] ? `, ${pulse.candidates[0].bpm.toFixed(1)} BPM (${pulse.state})` : ''}`);
    },
    stop: () => void detector.finish(),
  };
}
