import { d as defineProcessor } from '../processor-mVTNGpSw.js';
import '../offline-aYTj2ogD.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-DeOlI-Em.js';
import '../curve-a6ipfXb0.js';
import '../rack-8YTk9i7b.js';
import '../voice-BN2GhCh6.js';

const envelopeFollower = defineProcessor({
  name: "envelope_follower",
  wasm: new URL("../../wasm/modulators/envelope_follower.wasm", import.meta.url),
  inputs: 2,
  outputs: 1,
  params: [
    { name: "attack", default: 5e-3, min: 0, max: 1, unit: "s" },
    { name: "release", default: 0.1, min: 0, max: 5, unit: "s" },
    { name: "detector", default: 0, min: 0, max: 1, values: ["peak", "rms"] },
    { name: "low", default: -60, min: -100, max: 0, unit: "dB" },
    { name: "high", default: 0, min: -60, max: 12, unit: "dB" },
    { name: "invert", default: 0, min: 0, max: 1, values: ["off", "on"] }
  ]
});
const { spec, load, render, live } = envelopeFollower;

export { envelopeFollower, live, load, render, spec };
