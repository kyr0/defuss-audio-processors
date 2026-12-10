import { d as defineProcessor } from '../processor-B9lt1KQ9.js';
import { O as OSCILLATOR_PARAMS } from '../oscillator-nBJH93TR.js';
import '../offline-Dqgk37bq.js';
import '../spec-Bbndk8nJ.js';
import '../rack-CN35i9QW.js';
import '../voice-BN2GhCh6.js';
import '../rings-DeOlI-Em.js';

const square = defineProcessor({
  name: "square",
  wasm: new URL("../../wasm/producers/square.wasm", import.meta.url),
  inputs: 0,
  outputs: 1,
  params: [...OSCILLATOR_PARAMS, { name: "width", default: 0.5, min: 0.01, max: 0.99 }]
});
const { spec, load, render, live } = square;

export { live, load, render, spec, square };
