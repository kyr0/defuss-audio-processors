// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Harmonic exciter, one output per input channel: the band above `frequency` (Hz, a 12 dB per octave highpass),
 * divided by its own RMS level so a quiet band is excited as a loud one is, is driven by `drive` (dB) into an
 * antialiased tanh saturator blended toward an asymmetric curve by `even` (0 odd harmonics only, 1 even ones too),
 * scaled back to its level, highpassed again, lowpassed at `tone` (Hz; 20,000, the default, is no lowpass) and added
 * to the dry signal at `amount` (linear). `listen` on outputs only what is added. The saturator runs at `oversampling`
 * 2x (default) or 1x, the rate of builds before 2026-12-06. `frequency`, `drive`, `tone` and `listen` glide over
 * about 10 ms. Amount 0 passes the input bit for bit; the dry path has no latency. */
export const exciter = defineProcessor({
  name: 'exciter',
  wasm: new URL('../../wasm/effects/exciter.wasm', import.meta.url),
  params: [
    { name: 'frequency', default: 3000, min: 1000, max: 16000, unit: 'Hz' },
    { name: 'drive', default: 12, min: 0, max: 24, unit: 'dB' },
    { name: 'even', default: 0.3, min: 0, max: 1 },
    { name: 'amount', default: 0.25, min: 0, max: 1 },
    { name: 'listen', default: 0, min: 0, max: 1, values: ['off', 'on'] },
    { name: 'tone', default: 20000, min: 1000, max: 20000, unit: 'Hz' },
    { name: 'oversampling', default: 1, min: 0, max: 1, values: ['1x', '2x'] },
  ],
});
export const { spec, load, render, live } = exciter;
