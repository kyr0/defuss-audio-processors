import { d as defineProcessor } from '../processor-DKFhQ507.js';
import '../live-BORy8PKv.js';
import '../offline-VXfuVNh3.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-Bwm4_Iyk.js';
import '../curve-Dg1i1S5q.js';
import '../rack-Ch47PtQT.js';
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
