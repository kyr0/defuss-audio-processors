import { d as defineProcessor } from '../processor-Dv2haPA4.js';
import { O as OSCILLATOR_PARAMS } from '../oscillator-nBJH93TR.js';
import '../offline-Xc1DnsRj.js';
import '../spec-Bbndk8nJ.js';
import '../rack-BsKZudeN.js';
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
