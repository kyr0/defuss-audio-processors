import { defineProcessor } from '../index.js';
import '../spec-Bbv9TSF_.js';
import '../offline-CaLPeepB.js';
import '../rings-BVcw92xz.js';

const stereoImager = defineProcessor({
  name: "stereo_imager",
  wasm: new URL("../../wasm/effects/stereo_imager.wasm", import.meta.url),
  inputs: 2,
  outputs: 2,
  params: [
    { name: "width", default: 1, min: 0, max: 2 },
    { name: "monoBelow", default: 0, min: 0, max: 500, unit: "Hz" },
    { name: "output", default: 0, min: 0, max: 2, values: ["stereo", "mid", "side"] }
  ]
});
const { spec, load, render, live } = stereoImager;

export { live, load, render, spec, stereoImager };
