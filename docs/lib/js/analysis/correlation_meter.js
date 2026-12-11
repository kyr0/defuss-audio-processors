import { d as defineProcessor } from '../processor-BYDhju-G.js';
import '../offline-aYTj2ogD.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-DeOlI-Em.js';
import '../curve-Dg1i1S5q.js';
import '../rack-Mi_CPAe0.js';
import '../voice-BN2GhCh6.js';

const correlationMeter = defineProcessor({
  name: "correlation_meter",
  wasm: new URL("../../wasm/analysis/correlation_meter.wasm", import.meta.url),
  inputs: 2,
  outputs: 3,
  params: [{ name: "time", default: 0.6, min: 0.05, max: 3, unit: "s" }]
});
const { spec, load, render, live } = correlationMeter;

export { correlationMeter, live, load, render, spec };
