import { d as defineProcessor } from '../processor-Bsh1TmjY.js';
import '../offline-Crq_LDG7.js';
import '../spec-Bbv9TSF_.js';
import '../rings-Bq_Xbm7o.js';

const interpolator = defineProcessor({
  name: "interpolator",
  wasm: new URL("../../wasm/modulators/interpolator.wasm", import.meta.url),
  inputs: 1,
  outputs: 1,
  params: [
    { name: "value", default: 0, min: -1e6, max: 1e6 },
    { name: "time", default: 0.25, min: 0, max: 10, unit: "s" },
    { name: "curve", default: 0, min: -1, max: 1 },
    { name: "source", default: 0, min: 0, max: 1, values: ["value", "input"] }
  ]
});
const { spec, load, render, live } = interpolator;

export { interpolator, live, load, render, spec };
