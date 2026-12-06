// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';
import type { ParamSpec } from '../spec.ts';

const FREQUENCIES = [50, 120, 300, 700, 1600, 3600, 8000, 15000];
/** Band types in the order of the b<k>Type values. */
export const PARAMETRIC_EQ_TYPES = ['off', 'bell', 'lowShelf', 'highShelf', 'lowCut', 'highCut', 'notch', 'bandPass'] as const;
/** What a band filters, in the order of the b<k>Channel values: every channel, the mid or the side of each pair of
 * channels, or the first or second channel of each pair. */
export const PARAMETRIC_EQ_CHANNELS = ['stereo', 'mid', 'side', 'left', 'right'] as const;

const band = (k: number, frequency: number): ParamSpec[] => [
  { name: `b${k}Type`, default: 0, min: 0, max: 7, values: PARAMETRIC_EQ_TYPES },
  { name: `b${k}Frequency`, default: frequency, min: 20, max: 20000, unit: 'Hz' },
  { name: `b${k}Gain`, default: 0, min: -24, max: 24, unit: 'dB' },
  { name: `b${k}Q`, default: Math.SQRT1_2, min: 0.1, max: 18 },
  { name: `b${k}Slope`, default: 1, min: 0, max: 3, values: ['12 dB/oct', '24 dB/oct', '36 dB/oct', '48 dB/oct'] },
];

/** Eight-band parametric equalizer, one output per input channel, bands in series. Each band is off, a bell, a low or
 * high shelf (M. Vicanek's matched designs, which stay closer to the analog curve toward Nyquist than bilinear ones),
 * a low or high cut (Butterworth, 12 to 48 dB per octave; Q shapes the knee), a notch or a band pass. The shelves are
 * Butterworth shelves and ignore Q; gain applies to bells and shelves only, slope to cuts only. `b<k>Channel` picks
 * what a band filters: every channel (stereo), the mid or the side of each channel pair (1, 2), (3, 4), ..., or the
 * pair's left or right channel; a channel without a partner, a mono input among them, counts as mid. Every band runs
 * as a state-variable filter, so automated sweeps stay smooth. All bands off passes the input bit for bit; no
 * latency. */
export const parametricEq = defineProcessor({
  name: 'parametric_eq',
  wasm: new URL('../../wasm/effects/parametric_eq.wasm', import.meta.url),
  // b<k>Channel after all bands' other fields, so the ids of 5c848f2's 40 parameters stay
  params: [...FREQUENCIES.flatMap((frequency, i) => band(i + 1, frequency)),
    ...FREQUENCIES.map((_, i): ParamSpec => ({ name: `b${i + 1}Channel`, default: 0, min: 0, max: 4, values: PARAMETRIC_EQ_CHANNELS }))],
});
export const { spec, load, render, live } = parametricEq;
