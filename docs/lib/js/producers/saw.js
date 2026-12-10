import { d as defineProcessor } from '../processor-B-zAeVuM.js';
import { O as OSCILLATOR_PARAMS } from '../oscillator-nBJH93TR.js';
import '../offline-Xc1DnsRj.js';
import '../spec-Bbndk8nJ.js';
import '../rack-C2go4xUQ.js';
import '../voice-BN2GhCh6.js';
import '../rings-Beh1ngaQ.js';

const saw = defineProcessor({
  name: "saw",
  wasm: new URL("../../wasm/producers/saw.wasm", import.meta.url),
  inputs: 0,
  outputs: 1,
  params: [...OSCILLATOR_PARAMS, { name: "direction", default: 0, min: 0, max: 1, values: ["up", "down"] }]
});
const { spec, load, render, live } = saw;

export { live, load, render, saw, spec };
