/** @jsxImportSource defuss */
/** The envelope's view (moved from site/catalog.ts and site/processor-card.ts on 2026-12-09): its stages on an ADSR
 * chart, the powers as the chart's curves (power / 10, clamped). VERIFIED: e2e/docs.ts drives the chart on its card. */
import { envelope } from '../../modulators/envelope.ts';
import { chart, onDrag } from '../charts.ts';
import type { SetParam } from '../pads.tsx';

export const processor = envelope;

const START = { delay: 0, attack: 0.0005, hold: 0, decay: 1, sustain: 1, release: 0.09, attackCurve: 0, decayCurve: 0.2, releaseCurve: 0.2 };
const STAGES = ['delay', 'attack', 'hold', 'decay', 'sustain', 'release'] as const;

export const Figures = ({ id }: { id: string }) => (
  <div class="envelope" id={`env-${id}`} data-kind="adsr" data-size="sm" data-length="2" aria-label="Envelope curve">
    <script type="application/json" class="envelope-source">{JSON.stringify(START)}</script>
  </div>
);

export function bind(root: HTMLElement, set: SetParam) {
  const env = root.querySelector('.envelope');
  onDrag(root, (params) => {
    for (const k of STAGES) if (typeof params[k] === 'number') set(k, params[k] as number);
    if (typeof params.attackCurve === 'number') set('attackPower', 10 * params.attackCurve);
    if (typeof params.decayCurve === 'number') set('decayPower', -10 * params.decayCurve);
    if (typeof params.releaseCurve === 'number') set('releasePower', -10 * params.releaseCurve);
  });
  const c = (x: number) => Math.max(-1, Math.min(1, x / 10));
  return (p: Record<string, number>) => chart(env, { delay: p.delay, attack: p.attack, hold: p.hold, decay: p.decay, sustain: p.sustain, release: p.release, attackCurve: c(p.attackPower!), decayCurve: c(-p.decayPower!), releaseCurve: c(-p.releasePower!) });
}
