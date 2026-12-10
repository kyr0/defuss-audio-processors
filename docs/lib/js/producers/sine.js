import { d as defineProcessor } from '../processor-DjTa4kUr.js';
import { O as OSCILLATOR_PARAMS } from '../oscillator-nBJH93TR.js';
import '../offline-BMOTut6P.js';
import '../spec-Bbndk8nJ.js';
import '../rack-n46v95C5.js';
import '../voice-BN2GhCh6.js';
import '../rings-Beh1ngaQ.js';

const sine = defineProcessor({
  name: "sine",
  wasm: new URL("../../wasm/producers/sine.wasm", import.meta.url),
  inputs: 0,
  outputs: 1,
  params: [...OSCILLATOR_PARAMS]
});
const { spec, load, render, live } = sine;

export { live, load, render, sine, spec };
