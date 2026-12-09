/** @jsxImportSource defuss */
/** The Basic Pitch tool's view: no controls of its own (moved from site/catalog.ts on 2026-12-09). Its host is site/tool-card.ts, which runs the tool and writes
 * the readouts. VERIFIED: e2e/docs.ts runs its card. */
import { LOWEST_MIDI, NOTES, noteActivations, SAMPLE_RATE, sliceActivation } from '../../analysis/basic_pitch.ts';
import { create as createResampler } from '../../utilities/resampler.ts';
import { heatmap } from '../draw.ts';
import { noteName, type ToolHost, type ToolRun } from './live.ts';

export const tool = noteActivations;
/** Its live analysis (moved from site/tool-card.ts on 2026-12-09): the card's and a patch node's. */
export async function live(h: ToolHost): Promise<ToolRun> {
  const resampler = await createResampler('fast'), cols: Float32Array[] = [], keep = new Float32Array(h.rate);
  let since = 0, busy = false;
  h.label('live: slice activations of the last 0.5 s, C2 to A6, 8 per second');
  return {
    tick() {
      const block = h.read();
      if (block.length >= keep.length) keep.set(block.subarray(block.length - keep.length));
      else { keep.copyWithin(0, block.length); keep.set(block, keep.length - block.length); }
      since += block.length;
      if (since >= h.rate / 8 && !busy) {
        since = 0;
        busy = true;
        const slice = resampler.resample({ sampleRate: h.rate, channels: [keep.subarray(keep.length / 2)] }, SAMPLE_RATE).channels[0]!;
        void sliceActivation(slice).then((act) => { cols.push(act.map((v) => Math.min(1, v * 2.5))); while (cols.length > 160) cols.shift(); busy = false; });
      }
      heatmap(h.canvas, cols, NOTES, null, 15, 72);
      const last = cols.at(-1);
      if (last) h.say(`Live: ${[...last].map((v, i) => [v, i] as const).filter(([v]) => v > 0.25).map(([, i]) => noteName(LOWEST_MIDI + i)).join(' ') || '-'}`);
    },
    stop: () => undefined,
  };
}
