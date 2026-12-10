import { d as defineProcessor } from '../processor-Cf7Eg-Bo.js';
import '../offline-Xc1DnsRj.js';
import '../spec-Bbndk8nJ.js';
import '../rack-D2TzYkmb.js';
import '../voice-BN2GhCh6.js';
import '../rings-Beh1ngaQ.js';

const loudnessMeter = defineProcessor({
  name: "loudness_meter",
  wasm: new URL("../../wasm/analysis/loudness_meter.wasm", import.meta.url),
  inputs: 2,
  outputs: 7,
  params: [{ name: "running", default: 1, min: 0, max: 1, values: ["standby", "running"] }]
});
const { spec, load, render, live } = loudnessMeter;

export { live, load, loudnessMeter, render, spec };
