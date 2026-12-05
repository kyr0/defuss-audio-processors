import { defineProcessor } from '../index.js';
import '../spec-Bbv9TSF_.js';
import '../offline-CaLPeepB.js';
import '../rings-BVcw92xz.js';

const upsampler = defineProcessor({
  name: "upsampler",
  wasm: new URL("../../wasm/filters/upsampler.wasm", import.meta.url),
  params: [{ name: "oversampling", default: 1, min: 0, max: 3, values: ["1x", "2x", "4x", "8x"] }]
});
const { spec, load, render, live } = upsampler;

export { live, load, render, spec, upsampler };
