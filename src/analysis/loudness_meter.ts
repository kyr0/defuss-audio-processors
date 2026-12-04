// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Loudness meter in EBU Mode (EBU R 128, Tech 3341 and 3342; ITU-R BS.1770-4): stereo in; out the momentary
 * (400 ms) and short-term (3 s) loudness in LUFS, the gated integrated loudness in LUFS, the loudness range in LU, the
 * maximum true peak in dBTP, and the maximum momentary and short-term loudness in LUFS, all since the last reset.
 * Readings change every 100 ms and hold in between; -120 means silence or no reading yet (the range reads 0 then).
 * `running` 0 pauses the integrated loudness and the loudness range (stand-by); a reset starts a new measurement. */
export const loudnessMeter = defineProcessor({
  name: 'loudness_meter',
  wasm: new URL('../../wasm/analysis/loudness_meter.wasm', import.meta.url),
  inputs: 2,
  outputs: 7,
  params: [{ name: 'running', default: 1, min: 0, max: 1, values: ['standby', 'running'] }],
});
export const { spec, load, render, live } = loudnessMeter;
