/** @jsxImportSource defuss */
/** The key tool's view: the key profile and the chroma (moved from site/catalog.ts on 2026-12-09). Its host is site/tool-card.ts, which runs the tool and writes
 * the readouts. VERIFIED: e2e/docs.ts runs its card. */
import { detectKey, KeyDetector } from '../../analysis/key_detect.ts';
import { spectrum } from '../draw.ts';
import { OptionSelect } from '../options.tsx';
import { keyOptions, keyView, show, type ToolHost, type ToolRun } from './live.ts';

export const tool = detectKey;
export const Controls = ({ id }: { id: string }) => [
  <OptionSelect id={id} name="profile" title="profile" options={[['edma', 'EDMA (EDM)'], ['bgate', 'BGATE'], ['krumhansl', 'Krumhansl-Kessler'], ['temperley', 'Temperley']]} selected="edma" />,
  <OptionSelect id={id} name="chroma" title="chroma" options={[['fusion', 'fusion'], ['nnls', 'NNLS'], ['peak', 'peak']]} selected="fusion" />,
];
/** Its live analysis (moved from site/tool-card.ts on 2026-12-09): the card's and a patch node's. */
export async function live(h: ToolHost): Promise<ToolRun> {
  const detector = await KeyDetector.open({ sampleRate: h.rate, ...keyOptions(h.root) });
  let pushed = 0, shown = 0, spent = 0, open = true;
  h.load?.(() => ({ ms: spent, frames: pushed }));
  h.label('live: the key of everything heard so far');
  return {
    tick() {
      const block = h.read();
      if (block.length && open) { const t0 = performance.now(); detector.push(block); spent += performance.now() - t0; pushed += block.length; }
      spectrum(h.canvas, h.tap);
      // The ranking moves only when a 0.53 s segment completes: read it every half second once one has.
      if (open && pushed >= 0.6 * h.rate && pushed - shown >= h.rate / 2) {
        shown = pushed;
        show(h.result, keyView(detector.result(), `${(pushed / h.rate).toFixed(1)} s so far`));
        h.say(`Live: ${(pushed / h.rate).toFixed(1)} s pushed, ${spent.toFixed(0)} ms in the detector`);
      }
    },
    stop() { open = false; detector.finish(); },
  };
}
