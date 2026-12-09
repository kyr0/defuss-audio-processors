import { d as defineProcessor } from '../processor-Bsh1TmjY.js';
import '../offline-Crq_LDG7.js';
import '../spec-Bbv9TSF_.js';
import '../rings-Bq_Xbm7o.js';

const loudnessMeter = defineProcessor({
  name: "loudness_meter",
  wasm: new URL("../../wasm/analysis/loudness_meter.wasm", import.meta.url),
  inputs: 2,
  outputs: 7,
  params: [{ name: "running", default: 1, min: 0, max: 1, values: ["standby", "running"] }]
});
const { spec, load, render, live } = loudnessMeter;

export { live, load, loudnessMeter, render, spec };
