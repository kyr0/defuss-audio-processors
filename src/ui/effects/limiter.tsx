/** @jsxImportSource defuss */
/** The limiter's view (moved from site/catalog.ts and site/processor-card.ts on 2026-12-09): output level against
 * input level, unchanged below the ceiling and held at it above, with the ceiling's handle, and the level change the
 * host measures. The input gain moves the curve: out = min(in + gain, ceiling). VERIFIED: e2e/docs.ts runs its card. */
import { limiter } from '../../effects/limiter.ts';
import { chart, onDrag } from '../charts.ts';
import type { SetParam } from '../pads.tsx';
import { LevelChange } from '../tacho.tsx';
import type { ViewContext } from '../bind.ts';

export const processor = limiter;

const START = { threshold: -1, ratio: 100, knee: 0, makeup: 0, attack: 0.005, release: 0.1 };

export const Figures = ({ id }: { id: string }) => (
  <div class="dap-dynamics">
    <figure class="dap-curve">
      <div class="envelope" id={`env-${id}`} data-kind="dynamics" data-size="sm" data-range="48" aria-label="Limiter curve">
        <script type="application/json" class="envelope-source">{JSON.stringify(START)}</script>
      </div>
      <figcaption>Output level against input level: unchanged below the ceiling, held at it above; drag the ceiling</figcaption>
    </figure>
    <LevelChange />
  </div>
);

export function bind(root: HTMLElement, set: SetParam, view: ViewContext) {
  const env = root.querySelector('.envelope');
  onDrag(root, (params) => { if (typeof params.threshold === 'number') set('ceiling', params.threshold + (view.params().gain ?? 0)); });
  // a threshold of ceiling - gain plus a makeup of gain
  return (p: Record<string, number>) => { const gain = p.gain ?? 0; chart(env, { threshold: p.ceiling! - gain, ratio: 100, knee: 0, makeup: gain, release: Math.min(1, p.release!) }); };
}
