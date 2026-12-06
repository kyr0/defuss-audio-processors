// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Fractional delay line (Hermite interpolation); a time change crossfades from the old read to the new one over
 * 10 ms, without a pitch bend. Dry signal and feedback are glue code. */
export const delayLine = defineProcessor({
  name: 'delay_line',
  wasm: new URL('../../wasm/effects/delay_line.wasm', import.meta.url),
  params: [{ name: 'time', default: 0.25, min: 0, max: 60, unit: 's' }],
  capacity: { name: 'maxTime', default: 2, max: 60 },
});
export const { spec, load, render, live } = delayLine;
