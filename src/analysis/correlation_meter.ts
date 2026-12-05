// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Stereo correlation meter: inputs left and right; out on every sample the correlation of the channels (-1 to 1:
 * +1 mono, 0 unrelated, -1 inverted), the balance 10 log10(E[L^2] / E[R^2]) in dB and the side over mid energy
 * 10 log10(E[S^2] / E[M^2]) in dB, both within +-60. The averages are one-pole with time constant `time` (s). A
 * channel below -100 dBFS counts as silent: the correlation reads 0 then, and silence reads balance 0 and side over
 * mid -60. No latency. */
export const correlationMeter = defineProcessor({
  name: 'correlation_meter',
  wasm: new URL('../../wasm/analysis/correlation_meter.wasm', import.meta.url),
  inputs: 2,
  outputs: 3,
  params: [{ name: 'time', default: 0.6, min: 0.05, max: 3, unit: 's' }],
});
export const { spec, load, render, live } = correlationMeter;
