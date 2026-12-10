import { d as defineProcessor } from '../processor-CkuKXY3b.js';
import '../offline-Cso5SrRk.js';
import '../engine-DzR_yWgX.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-96zQJdNa.js';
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
