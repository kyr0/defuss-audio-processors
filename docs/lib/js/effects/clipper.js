import { defineProcessor } from '../index.js';
import '../spec-Bbv9TSF_.js';
import '../offline-CaLPeepB.js';
import '../rings-BVcw92xz.js';

const clipper = defineProcessor({
  name: "clipper",
  wasm: new URL("../../wasm/effects/clipper.wasm", import.meta.url),
  params: [
    { name: "drive", default: 0, min: 0, max: 24, unit: "dB" },
    { name: "ceiling", default: 0, min: -24, max: 0, unit: "dBFS" },
    { name: "knee", default: 0, min: 0, max: 1 },
    { name: "oversampling", default: 2, min: 0, max: 3, values: ["1x", "2x", "4x", "8x"] },
    { name: "safety", default: 0, min: 0, max: 1, values: ["off", "on"] }
  ]
});
const { spec, load, render, live } = clipper;

export { clipper, live, load, render, spec };
