import { d as defineProcessor } from '../processor-CJFzvYGf.js';
import '../offline-DEPWny7A.js';
import '../engine-CPoA2AI7.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-96zQJdNa.js';
import '../rings-Beh1ngaQ.js';

const upsampler = defineProcessor({
  name: "upsampler",
  wasm: new URL("../../wasm/filters/upsampler.wasm", import.meta.url),
  params: [{ name: "oversampling", default: 1, min: 0, max: 3, values: ["1x", "2x", "4x", "8x"] }]
});
const { spec, load, render, live } = upsampler;

export { live, load, render, spec, upsampler };
