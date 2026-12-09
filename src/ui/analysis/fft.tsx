/** @jsxImportSource defuss */
/** The FFT tool's view: its size (moved from site/catalog.ts on 2026-12-09). Its host is site/tool-card.ts, which runs the tool and writes
 * the readouts. VERIFIED: e2e/docs.ts runs its card. */
import { create } from '../../analysis/fft.ts';
import { heatmap } from '../draw.ts';
import { OptionSelect } from '../options.tsx';
import { bands, hann, option, type ToolHost, type ToolRun } from './live.ts';

export const tool = create;
export const Controls = ({ id }: { id: string }) => <OptionSelect id={id} name="size" title="size" options={['512', '1024', '2048', '4096', '8192'].map((v) => [v, v] as const)} selected="2048" />;
/** Its live analysis (moved from site/tool-card.ts on 2026-12-09): the card's and a patch node's. */
export async function live(h: ToolHost): Promise<ToolRun> {
  const size = Number(option(h.root, 'size')) || 2048, fft = await create(size), win = hann(size), buf = new Float32Array(size), cols: Float32Array[] = [];
  let fill = 0, spent = 0, count = 0;
  h.label(`live: spectrogram, ${size}-point FFT on the main thread`);
  return {
    tick() {
      const block = h.read();
      for (let i = 0; i < block.length; i++) {
        buf[fill++] = block[i]!;
        if (fill === size) {
          const t0 = performance.now();
          cols.push(bands(fft, buf, h.rate, 160, win));
          spent += performance.now() - t0;
          count++;
          buf.copyWithin(0, size / 2);
          fill = size / 2;
        }
      }
      while (cols.length > 240) cols.shift();
      heatmap(h.canvas, cols, 160, null);
      if (count) h.say(`Live: ${count} transforms of ${size} points, ${((spent * 1000) / count).toFixed(1)} µs each with windowing`);
    },
    stop: () => undefined,
  };
}
