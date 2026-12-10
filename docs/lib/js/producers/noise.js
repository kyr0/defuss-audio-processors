import { d as defineProcessor } from '../processor-YJFbiifq.js';
import '../offline-D-rvm5NB.js';
import '../engine-DzR_yWgX.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-96zQJdNa.js';
import '../rings-DeOlI-Em.js';

const noise = defineProcessor({
  name: "noise",
  wasm: new URL("../../wasm/producers/noise.wasm", import.meta.url),
  inputs: 0,
  outputs: 2,
  params: [
    { name: "color", default: 0, min: 0, max: 5, values: ["white", "pink", "brown", "blue", "violet", "velvet"] },
    { name: "level", default: -20, min: -120, max: 0, unit: "dB" },
    { name: "seed", default: 0, min: 0, max: 16777215 },
    { name: "density", default: 2e3, min: 1, max: 96e3, unit: "Hz" }
  ]
});
const { spec, load, render, live } = noise;

export { live, load, noise, render, spec };
