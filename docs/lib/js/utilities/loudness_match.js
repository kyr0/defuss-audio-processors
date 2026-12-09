import { defineProcessor } from '../index.js';
import '../spec-Bbv9TSF_.js';
import '../offline-CaLPeepB.js';
import '../rings-e2b4-8gI.js';

const loudnessMatch = defineProcessor({
  name: "loudness_match",
  wasm: new URL("../../wasm/utilities/loudness_match.wasm", import.meta.url),
  inputs: 4,
  outputs: 2,
  params: [
    { name: "window", default: 3, min: 0.01, max: 30, unit: "s" },
    { name: "maxGain", default: 24, min: 0, max: 60, unit: "dB" },
    { name: "smoothing", default: 0.5, min: 0, max: 10, unit: "s" },
    { name: "freeze", default: 0, min: 0, max: 1, values: ["off", "on"] }
  ]
});
const { spec, load, render, live } = loudnessMatch;

export { live, load, loudnessMatch, render, spec };
