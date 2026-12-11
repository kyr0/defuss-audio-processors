/** @jsxImportSource defuss */
/** The multiband compressor's view (moved from site/catalog.ts and site/processor-card.ts on 2026-12-09): each band's
 * whole static curve (curves.ts, the lower threshold and ratio included) under the chart's handles for its upper
 * threshold and ratio, captions with the bands' ranges from the crossovers applied and their attack and release in ms
 * (multibandCrossovers, multibandTimes), and the level change the host measures.
 * Why the band's own curve drawn under the chart: the chart's curve has one threshold and cannot show the lower one.
 * VERIFIED: tests/effects/multiband_compressor.test.ts checks curves.ts against the module within 0.002 dB. */
import { multibandCompressor, multibandCrossovers, multibandTimes } from '../../effects/multiband_compressor.ts';
import { chart, onDrag } from '../charts.ts';
import { compressorCurve } from '../curves.ts';
import type { SetParam } from '../pads.tsx';
import { drawLevels } from '../response.ts';
import { LevelChange } from '../tacho.tsx';

export const processor = multibandCompressor;

const BANDS = [['low', 'Low', 'below 120 Hz'], ['band', 'Mid', '120 Hz to 2.5 kHz'], ['high', 'High', 'above 2.5 kHz']] as const;
const START = { threshold: -28, ratio: 10, knee: 0, makeup: 0, attack: 0.01, release: 0.1 };

export const Figures = ({ id }: { id: string }) => (
  <div class="dap-dynamics">
    {BANDS.map(([b, title, range]) => (
      <figure class="dap-curve">
        <div class="envelope" id={`env-${id}-${b}`} data-kind="dynamics" data-size="sm" data-range="60" aria-label={`${title} band, upper threshold and ratio`}>
          <script type="application/json" class="envelope-source">{JSON.stringify(START)}</script>
        </div>
        <figcaption><b>{title} band</b> (<span data-range-text>{range}</span>; <span data-times-text>attack and release</span>): output level against input level, the lower threshold and ratio included; drag the upper threshold and ratio, the gain lifts the curve</figcaption>
      </figure>
    ))}
    <LevelChange />
  </div>
);

const hz = (f: number) => (f >= 1000 ? `${+(f / 1000).toFixed(2)} kHz` : `${Math.round(f)} Hz`);

export function bind(root: HTMLElement, set: SetParam) {
  const charts = Object.fromEntries(BANDS.map(([b]) => [b, root.querySelector<HTMLElement>(`.envelope[id$="-${b}"]`)]));
  onDrag(root, (params, _handle, el) => {
    const b = /-(low|band|high)$/.exec(el.id)?.[1];
    if (!b) return;
    if (typeof params.threshold === 'number') set(`${b}UpperThreshold`, params.threshold);
    if (typeof params.ratio === 'number') set(`${b}UpperRatio`, params.ratio >= 100 ? 1 : 1 - 1 / params.ratio);
  });
  return (p: Record<string, number>) => {
    for (const [b] of BANDS) {
      const r = p[`${b}UpperRatio`]!, el = charts[b] ?? null;
      chart(el, { threshold: p[`${b}UpperThreshold`], ratio: r >= 0.99 ? 100 : 1 / (1 - r), makeup: p[`${b}Gain`], knee: 0 });
      const s = { up: p[`${b}UpperThreshold`]!, rUp: r, low: p[`${b}LowerThreshold`]!, rLow: p[`${b}LowerRatio`]!, gain: p[`${b}Gain`]! };
      if (el) drawLevels(el, (L) => compressorCurve(L, s));
    }
    // the crossovers applied (the high one at least an octave above the low one) and each band's times in ms
    const { low, high } = multibandCrossovers({ ...p, enabledBands: 0 }), times = multibandTimes(p);
    const ranges: Record<string, string> = { low: `below ${hz(low!)}`, band: `${hz(low!)} to ${hz(high!)}`, high: `above ${hz(high!)}` };
    const ms = (v: number) => (v >= 100 ? `${Math.round(v)}` : `${+v.toPrecision(2)}`);
    BANDS.forEach(([b], k) => {
      const figure = charts[b]?.closest('figure'), range = figure?.querySelector('[data-range-text]'), time = figure?.querySelector('[data-times-text]');
      if (range) range.textContent = ranges[b]!;
      if (time) time.textContent = `attack ${ms(times.attackMs[k]!)} ms, release ${ms(times.releaseMs[k]!)} ms`;
    });
  };
}
