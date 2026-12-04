// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Level meter ported from Vital: stereo in; out the peak (left, right), the RMS (left, right) and the remembered
 * peak (left, right), updated every 64 samples. Peak and RMS follow an 8096-sample window; the remembered peak holds
 * for 50,000 samples, then decays. */
export const peakMeter = defineProcessor({
  name: 'peak_meter',
  wasm: new URL('../../wasm/utilities/peak_meter.wasm', import.meta.url),
  inputs: 2,
  outputs: 6,
  params: [],
});
export const { spec, load, render, live } = peakMeter;
