// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';
import { gate } from './gate.ts';

/** Gate keyed by another signal (plans/01 A5): inputs audio left, right and key left, right; out the audio, gated by
 * the key. The detection, the hold, the expander and the parameters are the gate's (effects/gate), in the same order;
 * the detector hears the key's two channels (through `keyHighpass` when on), so a kick opens a pad or a reverb's
 * return on every hit. No latency. Readings: gainReduction (dB) and open and holding (1 when the gate was open, or
 * holding open past the key, on any sample since the last read). */
export const sidechainGate = defineProcessor({
  name: 'sidechain_gate',
  wasm: new URL('../../wasm/effects/sidechain_gate.wasm', import.meta.url),
  inputs: 4,
  outputs: 2,
  params: gate.spec.params,
  telemetry: [{ name: 'gainReduction', unit: 'dB' }, { name: 'open', unit: '' }, { name: 'holding', unit: '' }],
});
export const { spec, load, render, live } = sidechainGate;
