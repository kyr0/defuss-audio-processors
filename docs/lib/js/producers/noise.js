import { defineProcessor } from '../index.js';
import '../spec-Bbv9TSF_.js';
import '../offline-CaLPeepB.js';
import '../rings-BVcw92xz.js';

const noise = defineProcessor({
  name: "noise",
  wasm: new URL("../../wasm/producers/noise.wasm", import.meta.url),
  inputs: 0,
  outputs: 2,
  params: [
    { name: "color", default: 0, min: 0, max: 2, values: ["white", "pink", "brown"] },
    { name: "level", default: -20, min: -120, max: 0, unit: "dB" },
    { name: "seed", default: 0, min: 0, max: 16777215 }
  ]
});
const { spec, load, render, live } = noise;

export { live, load, noise, render, spec };
