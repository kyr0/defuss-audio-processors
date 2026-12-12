import { s as sampleCapacity } from '../offline-VXfuVNh3.js';
import { d as defineProcessor } from '../processor-DKFhQ507.js';
import '../spec-Bbndk8nJ.js';
import '../live-BORy8PKv.js';
import '../protocol-BsO-_d7a.js';
import '../rings-Bwm4_Iyk.js';
import '../curve-Dg1i1S5q.js';
import '../rack-Ch47PtQT.js';
import '../voice-BN2GhCh6.js';

const base = defineProcessor({
  name: "sample_source",
  wasm: new URL("../../wasm/producers/sample_source.wasm", import.meta.url),
  inputs: 0,
  outputs: 2,
  params: [
    { name: "transpose", default: 0, min: -96, max: 96, unit: "semitone" },
    { name: "tune", default: 0, min: -1, max: 1, unit: "semitone" },
    { name: "level", default: 0.70710678, min: 0, max: 1.41421356237 },
    { name: "pan", default: 0, min: -1, max: 1 },
    { name: "loop", default: 1, min: 0, max: 1, values: ["off", "on"] },
    { name: "bounce", default: 0, min: 0, max: 1, values: ["off", "on"] },
    { name: "randomStart", default: 0, min: 0, max: 1, values: ["off", "on"] },
    { name: "noteOn", default: 0, min: 0, max: 1 }
  ],
  // The longest recording in seconds at the processing rate (frames = maxLength * sampleRate). render and live size
  // it to their `sample` when it is omitted, so the default reserves nothing.
  capacity: { name: "maxLength", default: 0, max: 60 }
});
function check(sample) {
  const { channels, sampleRate } = sample;
  if (channels.length < 1 || channels.length > 2 || channels.some((c) => c.length !== channels[0].length))
    throw new RangeError("sample_source: a sample has 1 or 2 channels of equal length");
  if (!(sampleRate >= 1e3 && sampleRate <= 768e3))
    throw new RangeError(`sample_source: sample rate ${sampleRate} outside [1000, 768000]`);
}
function capacity(options, sampleRate) {
  const { sample } = options;
  if (!sample) return options.capacity;
  check(sample);
  if (options.capacity !== void 0) return options.capacity;
  return sampleCapacity(sample.channels[0].length, sampleRate);
}
const sampleSource = {
  ...base,
  render: async (options) => base.render({ ...options, capacity: capacity(options, options.sampleRate) }),
  live: async (context, options = {}) => {
    const running = await base.live(context, { ...options, capacity: capacity(options, context.sampleRate) });
    const load2 = running.loadSample;
    const loadSample = async (sample) => {
      check(sample);
      return load2(sample);
    };
    return Object.assign(running, { loadSample });
  }
};
const { spec, load, render, live } = sampleSource;

export { live, load, render, sampleSource, spec };
