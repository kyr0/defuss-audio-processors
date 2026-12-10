import { d as defineProcessor } from '../processor-CkuKXY3b.js';
import '../offline-Cso5SrRk.js';
import '../engine-DzR_yWgX.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-96zQJdNa.js';
import '../rings-Beh1ngaQ.js';

const triggerRandom = defineProcessor({
  name: "trigger_random",
  wasm: new URL("../../wasm/modulators/trigger_random.wasm", import.meta.url),
  inputs: 0,
  outputs: 1,
  params: [
    { name: "seed", default: 0, min: 0, max: 16777215 },
    { name: "noteOn", default: 0, min: 0, max: 1 },
    { name: "smooth", default: 5e-3, min: 0, max: 1, unit: "s" }
  ]
});
const { spec, load, render, live } = triggerRandom;

export { live, load, render, spec, triggerRandom };
