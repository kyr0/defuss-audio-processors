import { d as defineProcessor } from '../processor-DKFhQ507.js';
import { O as OSCILLATOR_PARAMS } from '../oscillator-nBJH93TR.js';
import '../live-BORy8PKv.js';
import '../offline-VXfuVNh3.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-Bwm4_Iyk.js';
import '../curve-Dg1i1S5q.js';
import '../rack-Ch47PtQT.js';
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
