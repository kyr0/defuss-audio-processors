import { defineProcessor } from '../index.js';
import { O as OSCILLATOR_PARAMS } from '../oscillator-nBJH93TR.js';
import '../spec-Bbv9TSF_.js';
import '../offline-CaLPeepB.js';
import '../rings-e2b4-8gI.js';

const triangle = defineProcessor({
  name: "triangle",
  wasm: new URL("../../wasm/producers/triangle.wasm", import.meta.url),
  inputs: 0,
  outputs: 1,
  params: [...OSCILLATOR_PARAMS, { name: "symmetry", default: 0.5, min: 0.01, max: 0.99 }]
});
const { spec, load, render, live } = triangle;

export { live, load, render, spec, triangle };
