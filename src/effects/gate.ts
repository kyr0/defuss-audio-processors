// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Noise gate, one output per input channel with the detection linked across all of them. It opens on the first
 * sample whose peak, the largest |x| of any channel, reaches `threshold` (dBFS), and closes `hold` seconds after the
 * peak last reached `threshold - hysteresis`. The gain follows with the time constants `attack` and `release` toward
 * 1 or the closed gain `range` (dB; 0 passes everything). `keyHighpass` (Hz, 0 off, 20 to 2000 on) filters what the
 * detector hears through a second-order Butterworth highpass, the audio not: at 500 Hz a kick's low end can no longer
 * hold a hi-hat gate open. `mode` expander (1) keeps that detection, but closed it expands instead of jumping to
 * range: the gain is (ratio - 1) times the held peak's distance below the threshold in dB, at least `range`, so a peak
 * 12 dB under the threshold gets -12 dB at `ratio` 2 and 0 dB at 1. The held peak is the largest |x| held for `hold`.
 * Gate mode (0) ignores ratio and renders as before the mode existed. No latency. */
export const gate = defineProcessor({
  name: 'gate',
  wasm: new URL('../../wasm/effects/gate.wasm', import.meta.url),
  params: [
    { name: 'threshold', default: -40, min: -100, max: 0, unit: 'dB' },
    { name: 'hysteresis', default: 6, min: 0, max: 40, unit: 'dB' },
    { name: 'attack', default: 0.001, min: 0, max: 1, unit: 's' },
    { name: 'hold', default: 0.05, min: 0, max: 4, unit: 's' },
    { name: 'release', default: 0.1, min: 0, max: 10, unit: 's' },
    { name: 'range', default: -80, min: -100, max: 0, unit: 'dB' },
    { name: 'keyHighpass', default: 0, min: 0, max: 2000, unit: 'Hz' },
    { name: 'mode', default: 0, min: 0, max: 1, values: ['gate', 'expander'] },
    { name: 'ratio', default: 2, min: 1, max: 10 },
  ],
  /** gainReduction: the largest reduction of the gain it applied since the last read (dB, positive = attenuation; the
   * range when closed); open and holding: 1 when the gate was open, or holding open past the close level, at the end
   * of a process call since the last read (wasm/effects/gate.c). */
  telemetry: [{ name: 'gainReduction', unit: 'dB' }, { name: 'open', unit: '' }, { name: 'holding', unit: '' }],
});
export const { spec, load, render, live } = gate;
