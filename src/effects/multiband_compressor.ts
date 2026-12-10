// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

const ratio = (band: string, kind: 'Upper' | 'Lower', value: number) =>
  ({ name: `${band}${kind}Ratio`, default: value, min: kind === 'Upper' ? 0 : -1, max: 1 });
const threshold = (band: string, kind: 'Upper' | 'Lower', value: number) =>
  ({ name: `${band}${kind}Threshold`, default: value, min: -100, max: 12, unit: 'dB' });

/** Multiband compressor ported from Vital: crossovers at `lowCrossover` and `highCrossover` split each channel into
 * low, band and high, and each band is compressed above its upper threshold and lifted (positive ratio) or expanded
 * (negative) below its lower threshold. A ratio r turns a level L dB past threshold T into T + (1 - r)(L - T): upper
 * ratio 0.5 is 2:1, 1 a limiter. `attack` and `release` are Vital's 0 to 1 knobs (0.5 = each band's base time,
 * 2.8/1.4/0.7 ms attack and 40/28/15 ms release, scaled by e^(8 knob - 4)). `enabledBands` selects three bands, the
 * low split only (low and band settings), the high split only (band and high settings) or no split (band settings).
 * The crossovers are this port's: Vital fixes them at its defaults, 120 Hz and 2500 Hz. The high crossover applied is
 * max(highCrossover, 2 lowCrossover), so the band spans at least an octave, in every layout. Changes apply every 64
 * samples and glide in two stages, which start flat: thresholds over 60 ms and gains over 30 ms (in dB), crossovers
 * over 30 ms (in octaves), the others over 10 ms; a crossover change keeps the filters' state. Defaults are Vital's. */
export const multibandCompressor = defineProcessor({
  name: 'multiband_compressor',
  wasm: new URL('../../wasm/effects/multiband_compressor.wasm', import.meta.url),
  params: [
    ratio('low', 'Upper', 0.9), ratio('band', 'Upper', 0.857), ratio('high', 'Upper', 1),
    ratio('low', 'Lower', 0.8), ratio('band', 'Lower', 0.8), ratio('high', 'Lower', 0.8),
    threshold('low', 'Upper', -28), threshold('band', 'Upper', -25), threshold('high', 'Upper', -30),
    threshold('low', 'Lower', -35), threshold('band', 'Lower', -36), threshold('high', 'Lower', -35),
    { name: 'lowGain', default: 16.3, min: -30, max: 30, unit: 'dB' },
    { name: 'bandGain', default: 11.7, min: -30, max: 30, unit: 'dB' },
    { name: 'highGain', default: 16.3, min: -30, max: 30, unit: 'dB' },
    { name: 'attack', default: 0.5, min: 0, max: 1 },
    { name: 'release', default: 0.5, min: 0, max: 1 },
    { name: 'enabledBands', default: 0, min: 0, max: 3, values: ['multiband', 'lowBand', 'highBand', 'singleBand'] },
    { name: 'mix', default: 1, min: 0, max: 1 },
    { name: 'lowCrossover', default: 120, min: 40, max: 1000, unit: 'Hz' },
    { name: 'highCrossover', default: 2500, min: 1000, max: 16000, unit: 'Hz' },
  ],
  telemetry: [
    { name: 'lowGainReduction', unit: 'dB' }, { name: 'bandGainReduction', unit: 'dB' }, { name: 'highGainReduction', unit: 'dB' },
    { name: 'lowGainBoost', unit: 'dB' }, { name: 'bandGainBoost', unit: 'dB' }, { name: 'highGainBoost', unit: 'dB' },
  ],
});
export const { spec, load, render, live } = multibandCompressor;
