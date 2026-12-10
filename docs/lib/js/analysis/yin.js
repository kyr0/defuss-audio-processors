import { d as defineProcessor } from '../processor-YJFbiifq.js';
import '../offline-D-rvm5NB.js';
import '../engine-DzR_yWgX.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-96zQJdNa.js';
import '../rings-DeOlI-Em.js';

const yin = defineProcessor({
  name: "yin",
  wasm: new URL("../../wasm/analysis/yin.wasm", import.meta.url),
  inputs: 1,
  outputs: 2,
  params: [
    { name: "fmin", default: 60, min: 20, max: 2e4, unit: "Hz" },
    { name: "fmax", default: 2e3, min: 20, max: 2e4, unit: "Hz" },
    { name: "threshold", default: 0.1, min: 0, max: 1 },
    { name: "hop", default: 0.01, min: 1e-3, max: 1, unit: "s" }
  ],
  capacity: { name: "window", default: 0.04, max: 0.5 }
});
const { spec, load, render, live } = yin;

export { live, load, render, spec, yin };
