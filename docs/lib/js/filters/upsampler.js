import { d as defineProcessor } from '../processor-CBgdGR8w.js';
import '../offline-aYTj2ogD.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-DeOlI-Em.js';
import '../curve-Dg1i1S5q.js';
import '../rack-C3ZuSYDl.js';
import '../voice-BN2GhCh6.js';

const upsampler = defineProcessor({
  name: "upsampler",
  wasm: new URL("../../wasm/filters/upsampler.wasm", import.meta.url),
  params: [{ name: "oversampling", default: 1, min: 0, max: 3, values: ["1x", "2x", "4x", "8x"] }]
});
const { spec, load, render, live } = upsampler;

export { live, load, render, spec, upsampler };
