/** A waveshaper's transfer curve, output against input, drawn beside its knobs (plans/2026-12-05_22-48_card-ux.md,
 * decision 3). The curve is measured, not re-derived: a staircase of held input levels rendered through the module,
 * each level's output read at the end of its hold, so drive, knee, ceiling, output and mix all show as the module
 * applies them. VERIFIED: a 2026-12-06 probe found clipper, adaa_saturate and distortion settled on their static curve
 * within half of a 2048-sample hold; tests/site/transfer.test.ts checks adaa_saturate's tanh curve. */
import type { Processor } from 'defuss-audio-processors';

/** The input span drawn, plus and minus: past full scale, where the shaping happens. */
export const SPAN = 1.5;
/** Input levels from -SPAN to +SPAN. */
export const LEVELS = Float64Array.from({ length: 121 }, (_, i) => -SPAN + (2 * SPAN * i) / 120);
/** Samples each level is held: twice what the probe needed to settle. */
const HOLD = 2048;

/** The module's output at each of LEVELS, at `params`. */
/** Settings the measurement overrides: the clipper's safety stage (on by default since 2026-12-07) holds a gain
 * reduction for 0.5 s, so one step's overshoot would lower the next levels' readings (by up to 0.148 at the docs
 * preset), while at a held level it changes the output by at most 5.3e-5 (the clipper unit's probe, 2026-12-07). */
const STATIC: Record<string, Record<string, number>> = { clipper: { safety: 0 } };

export async function measureTransfer(processor: Processor, params: Record<string, number>, rate: number): Promise<Float64Array> {
  const x = new Float32Array(LEVELS.length * HOLD);
  LEVELS.forEach((v, i) => x.fill(v, i * HOLD, (i + 1) * HOLD));
  const [y] = await processor.render({ sampleRate: rate, input: [x], params: { ...params, ...STATIC[processor.spec.name] } });
  return LEVELS.map((_, i) => y![(i + 1) * HOLD - 1]!);
}

/** The view's markup: a square plot of plus and minus SPAN on both axes, full scale marked, the identity dashed. */
export function transferMarkup(label: string): string {
  const at = (v: number) => (((v + SPAN) / (2 * SPAN)) * 1000).toFixed(1);
  const grid = [-1, 0, 1].map((v) => `M${at(v)} 0V1000M0 ${at(-v)}H1000`).join('');
  return `<svg class="dap-transfer" viewBox="0 0 1000 1000" role="img" aria-label="${label}"><path class="dap-transfer-grid" d="${grid}" vector-effect="non-scaling-stroke"/><path class="dap-transfer-identity" d="M0 1000L1000 0" vector-effect="non-scaling-stroke"/><path class="dap-transfer-curve" vector-effect="non-scaling-stroke"/></svg>`;
}

/** Draws `out` (at LEVELS) into the view; outputs past the span leave the box. */
export function drawTransfer(svg: SVGSVGElement, out: ArrayLike<number>): void {
  const x = (v: number) => (((v + SPAN) / (2 * SPAN)) * 1000).toFixed(1);
  const y = (v: number) => ((1 - (Math.max(-2 * SPAN, Math.min(2 * SPAN, v)) + SPAN) / (2 * SPAN)) * 1000).toFixed(1);
  let d = '';
  for (let i = 0; i < LEVELS.length; i++) d += `${i ? 'L' : 'M'}${x(LEVELS[i]!)} ${y(out[i]!)}`;
  svg.querySelector('.dap-transfer-curve')?.setAttribute('d', d);
}
