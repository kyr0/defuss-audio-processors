// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Vital's reverb (not effects/defuss_reverb): a 16-line feedback delay network, stereo in and out. `decay` is the T60 of the
 * tank loss in seconds; cutoffs are MIDI notes (Hz = 8.1758 * 2^(note / 12)) of the input band and the damping
 * shelves, whose gains are in dB; `chorusAmount` and `chorusFrequency` modulate the lines; `size` scales them by
 * 2^(4 size - 3); `delay` is the predelay in seconds; `wet` an equal-power crossfade. Changes apply every 64 samples
 * and glide without a click (this port's, against Vital's clicks): wet and the shelves' gains per sample over 10 ms,
 * decay and the cutoffs over 10 ms in steps of 64 samples, chorusAmount over 30 ms; a size or predelay change
 * crossfades two reads over 10 ms. */
export const reverb = defineProcessor({
  name: 'reverb',
  wasm: new URL('../../wasm/effects/reverb.wasm', import.meta.url),
  inputs: 2,
  outputs: 2,
  params: [
    { name: 'decay', default: 1, min: 0.1, max: 100, unit: 's' },
    { name: 'preLowCutoff', default: 0, min: 0, max: 130, unit: 'note' },
    { name: 'preHighCutoff', default: 110, min: 0, max: 130, unit: 'note' },
    { name: 'lowCutoff', default: 0, min: 0, max: 130, unit: 'note' },
    { name: 'lowGain', default: 0, min: -24, max: 0, unit: 'dB' },
    { name: 'highCutoff', default: 90, min: 0, max: 130, unit: 'note' },
    { name: 'highGain', default: -1, min: -24, max: 0, unit: 'dB' },
    { name: 'chorusAmount', default: 0.05, min: 0, max: 1 },
    { name: 'chorusFrequency', default: 0.25, min: 0, max: 16, unit: 'Hz' },
    { name: 'size', default: 0.5, min: 0, max: 1 },
    { name: 'delay', default: 0, min: 0, max: 4, unit: 's' },
    { name: 'wet', default: 0.25, min: 0, max: 1 },
  ],
  capacity: { name: 'maxDelay', default: 1, max: 4 },
});
export const { spec, load, render, live } = reverb;
