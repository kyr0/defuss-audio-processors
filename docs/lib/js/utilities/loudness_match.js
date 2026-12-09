import { d as defineProcessor } from '../processor-CmgShDlP.js';
import '../offline-DEPWny7A.js';
import '../engine-CPoA2AI7.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-96zQJdNa.js';
import '../rings-Beh1ngaQ.js';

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
