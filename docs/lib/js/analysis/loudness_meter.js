import { d as defineProcessor } from '../processor-mVTNGpSw.js';
import '../offline-aYTj2ogD.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-DeOlI-Em.js';
import '../curve-a6ipfXb0.js';
import '../rack-8YTk9i7b.js';
import '../voice-BN2GhCh6.js';

const loudnessMeter = defineProcessor({
  name: "loudness_meter",
  wasm: new URL("../../wasm/analysis/loudness_meter.wasm", import.meta.url),
  inputs: 2,
  outputs: 7,
  params: [{ name: "running", default: 1, min: 0, max: 1, values: ["standby", "running"] }]
});
const { spec, load, render, live } = loudnessMeter;

export { live, load, loudnessMeter, render, spec };
