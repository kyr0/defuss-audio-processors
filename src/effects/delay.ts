// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Vital's stereo feedback delay (not effects/delay_line): the echo repeats `frequency` times per second (right
 * channel: `frequencyAux` in the stereo and ping-pong styles), arriving sampleRate / frequency + 1 samples after its
 * input; the feedback path is saturated and band-filtered around `filterCutoff` (a MIDI note) by +-96 `filterSpread`
 * notes. `wet` is an equal-power crossfade. Changes apply every 64 samples. A time change (frequency, frequencyAux, a
 * style that changes them) crossfades the old echoes into the new ones over 10 ms, without Vital's pitch glide; the
 * glide from Vital's initial 2 Hz toward the frequencies set at the start stays. */
export const delay = defineProcessor({
  name: 'delay',
  wasm: new URL('../../wasm/effects/delay.wasm', import.meta.url),
  inputs: 2,
  outputs: 2,
  params: [
    { name: 'wet', default: 0.3334, min: 0, max: 1 },
    { name: 'frequency', default: 4, min: 0.01, max: 20000, unit: 'Hz' },
    { name: 'frequencyAux', default: 4, min: 0.01, max: 20000, unit: 'Hz' },
    { name: 'feedback', default: 0.5, min: -1, max: 1 },
    { name: 'damping', default: 0, min: 0, max: 1 },
    {
      name: 'style', default: 0, min: 0, max: 6,
      values: ['mono', 'stereo', 'pingPong', 'midPingPong', 'clampedDampened', 'clampedUnfiltered', 'unclampedUnfiltered'],
    },
    { name: 'filterCutoff', default: 60, min: 8, max: 136, unit: 'note' },
    { name: 'filterSpread', default: 1, min: 0, max: 1 },
  ],
  capacity: { name: 'maxTime', default: 4, max: 60 },
});
export const { spec, load, render, live } = delay;
