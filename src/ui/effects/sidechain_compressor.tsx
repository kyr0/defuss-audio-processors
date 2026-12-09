/** @jsxImportSource defuss */
/** The sidechain compressor's view (moved from site/catalog.ts and site/processor-card.ts on 2026-12-09): output
 * level against the detector's level, with handles for the threshold (up and down: the knee) and the ratio.
 * VERIFIED: e2e/docs.ts runs its card and finds the keys ducked under the groove. */
import { sidechainCompressor } from '../../effects/sidechain_compressor.ts';
import { chart, onDrag } from '../charts.ts';
import type { SetParam } from '../pads.tsx';

export const processor = sidechainCompressor;

const START = { threshold: -24, ratio: 4, knee: 6, makeup: 0, attack: 0.002, release: 0.15 };
const KEYS = ['threshold', 'ratio', 'knee', 'makeup', 'attack', 'release'] as const;

export const Figures = ({ id }: { id: string }) => (
  <div class="dap-dynamics">
    <figure class="dap-curve">
      <div class="envelope" id={`env-${id}`} data-kind="dynamics" data-size="sm" data-range="60" aria-label="Compressor curve">
        <script type="application/json" class="envelope-source">{JSON.stringify(START)}</script>
      </div>
      <figcaption>Output level against the detector's level: drag the threshold (up and down sets the knee) and the ratio; makeup lifts the curve</figcaption>
    </figure>
  </div>
);

export function bind(root: HTMLElement, set: SetParam) {
  const env = root.querySelector('.envelope');
  onDrag(root, (params) => { for (const k of KEYS) if (typeof params[k] === 'number') set(k, params[k] as number); });
  return (p: Record<string, number>) => chart(env, Object.fromEntries(KEYS.map((k) => [k, p[k]])));
}
