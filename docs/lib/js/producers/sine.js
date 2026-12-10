import { d as defineProcessor } from '../processor-mVTNGpSw.js';
import { O as OSCILLATOR_PARAMS } from '../oscillator-nBJH93TR.js';
import '../offline-aYTj2ogD.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-DeOlI-Em.js';
import '../curve-a6ipfXb0.js';
import '../rack-8YTk9i7b.js';
import '../voice-BN2GhCh6.js';

const sine = defineProcessor({
  name: "sine",
  wasm: new URL("../../wasm/producers/sine.wasm", import.meta.url),
  inputs: 0,
  outputs: 1,
  params: [...OSCILLATOR_PARAMS]
});
const { spec, load, render, live } = sine;

export { live, load, render, sine, spec };
