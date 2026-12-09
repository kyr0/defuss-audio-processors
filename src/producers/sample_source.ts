// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import type { Recording } from '../engine.ts';
import { defineProcessor, type Processor } from '../processor.ts';

export type { Recording } from '../engine.ts';

const base = defineProcessor({
  name: 'sample_source',
  wasm: new URL('../../wasm/producers/sample_source.wasm', import.meta.url),
  inputs: 0,
  outputs: 2,
  params: [
    { name: 'transpose', default: 0, min: -96, max: 96, unit: 'semitone' },
    { name: 'tune', default: 0, min: -1, max: 1, unit: 'semitone' },
    { name: 'level', default: 0.70710678, min: 0, max: 1.41421356237 },
    { name: 'pan', default: 0, min: -1, max: 1 },
    { name: 'loop', default: 1, min: 0, max: 1, values: ['off', 'on'] },
    { name: 'bounce', default: 0, min: 0, max: 1, values: ['off', 'on'] },
    { name: 'randomStart', default: 0, min: 0, max: 1, values: ['off', 'on'] },
    { name: 'noteOn', default: 0, min: 0, max: 1 },
  ],
  // The longest recording in seconds at the processing rate (frames = maxLength * sampleRate). render and live size
  // it to their `sample` when it is omitted, so the default reserves nothing.
  capacity: { name: 'maxLength', default: 0, max: 60 },
});

/** Throws unless `sample` is a recording this module takes: 1 or 2 channels of equal length at 1 kHz to 768 kHz. */
function check(sample: Recording): void {
  const { channels, sampleRate } = sample;
  if (channels.length < 1 || channels.length > 2 || channels.some((c) => c.length !== channels[0]!.length))
    throw new RangeError('sample_source: a sample has 1 or 2 channels of equal length');
  if (!(sampleRate >= 1000 && sampleRate <= 768000))
    throw new RangeError(`sample_source: sample rate ${sampleRate} outside [1000, 768000]`);
}

/** The capacity to create the instance with: the one given, else the smallest float32 number of seconds whose frames,
 * ceil(seconds * sampleRate) in the module, hold the whole sample. Checks the sample first. */
function capacity(options: { sample?: Recording; capacity?: number }, sampleRate: number): number | undefined {
  const { sample } = options;
  if (!sample) return options.capacity;
  check(sample);
  if (options.capacity !== undefined) return options.capacity;
  const frames = sample.channels[0]!.length, rate = Math.fround(sampleRate);
  let seconds = Math.fround(frames / rate);
  if (seconds * rate < frames) seconds = Math.fround(seconds * (1 + 2 ** -23)); // one float32 step up
  return seconds;
}

/** Sample player ported from Vital, a generator with a stereo output: plays `sample` (a recording as Web Audio gives
 * it, mono or stereo at its own rate) from the start at each `noteOn` event (value 1) and at the first sample,
 * transposed by `transpose` + `tune` semitones, once, looped or bouncing back and forth, from a random position with
 * `randomStart`, panned and scaled by `level`^2. Changes apply every 64 samples. Without a sample it outputs silence.
 * Live, `loadSample` swaps the recording of the running node; playback goes on at the same position in the new one. Its
 * capacity is fixed at creation and sized to the first `sample` unless `capacity` is given, so pass `capacity` to swap
 * in longer recordings. */
export const sampleSource: Processor = {
  ...base,
  render: async (options) => base.render({ ...options, capacity: capacity(options, options.sampleRate) }),
  live: async (context, options = {}) => {
    const running = await base.live(context, { ...options, capacity: capacity(options, context.sampleRate) });
    // Channel count, lengths and rate are checked here, so the worklet can only reject a recording for its capacity.
    const load = running.loadSample;
    const loadSample = async (sample: Recording) => {
      check(sample);
      return load(sample);
    };
    // assigned, not spread: a spread would freeze Live's getters (first) at their values now
    return Object.assign(running, { loadSample });
  },
};
export const { spec, load, render, live } = sampleSource;
