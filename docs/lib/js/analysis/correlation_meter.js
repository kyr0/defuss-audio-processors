import { d as defineProcessor } from '../processor-BqN9ZsAh.js';
import '../offline-Xc1DnsRj.js';
import '../spec-Bbndk8nJ.js';
import '../rack-P_rRZOCe.js';
import '../voice-BN2GhCh6.js';
import '../rings-Beh1ngaQ.js';

const correlationMeter = defineProcessor({
  name: "correlation_meter",
  wasm: new URL("../../wasm/analysis/correlation_meter.wasm", import.meta.url),
  inputs: 2,
  outputs: 3,
  params: [{ name: "time", default: 0.6, min: 0.05, max: 3, unit: "s" }]
});
const { spec, load, render, live } = correlationMeter;

export { correlationMeter, live, load, render, spec };
