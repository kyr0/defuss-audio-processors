import { d as defineProcessor } from '../processor-Cf7Eg-Bo.js';
import '../offline-Xc1DnsRj.js';
import '../spec-Bbndk8nJ.js';
import '../rack-D2TzYkmb.js';
import '../voice-BN2GhCh6.js';
import '../rings-Beh1ngaQ.js';

const stereoImager = defineProcessor({
  name: "stereo_imager",
  wasm: new URL("../../wasm/effects/stereo_imager.wasm", import.meta.url),
  inputs: 2,
  outputs: 2,
  params: [
    { name: "width", default: 1, min: 0, max: 2 },
    { name: "monoBelow", default: 0, min: 0, max: 500, unit: "Hz" },
    { name: "output", default: 0, min: 0, max: 2, values: ["stereo", "mid", "side"] },
    { name: "lowWidth", default: 1, min: 0, max: 2 },
    { name: "highWidth", default: 1, min: 0, max: 2 },
    { name: "lowCrossover", default: 200, min: 20, max: 1e3, unit: "Hz" },
    { name: "highCrossover", default: 4e3, min: 1e3, max: 2e4, unit: "Hz" }
  ]
});
const { spec, load, render, live } = stereoImager;

export { live, load, render, spec, stereoImager };
