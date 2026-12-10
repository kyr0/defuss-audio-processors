import { d as defineProcessor } from '../processor-CkuKXY3b.js';
import '../offline-Cso5SrRk.js';
import '../engine-DzR_yWgX.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-96zQJdNa.js';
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
