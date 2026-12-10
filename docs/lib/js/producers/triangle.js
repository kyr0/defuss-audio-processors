import { d as defineProcessor } from '../processor-YJFbiifq.js';
import { O as OSCILLATOR_PARAMS } from '../oscillator-nBJH93TR.js';
import '../offline-D-rvm5NB.js';
import '../engine-DzR_yWgX.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-96zQJdNa.js';
import '../rings-DeOlI-Em.js';

const triangle = defineProcessor({
  name: "triangle",
  wasm: new URL("../../wasm/producers/triangle.wasm", import.meta.url),
  inputs: 0,
  outputs: 1,
  params: [...OSCILLATOR_PARAMS, { name: "symmetry", default: 0.5, min: 0.01, max: 0.99 }]
});
const { spec, load, render, live } = triangle;

export { live, load, render, spec, triangle };
