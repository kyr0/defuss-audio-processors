import { defineProcessor } from '../index.js';
import '../spec-Bbv9TSF_.js';
import '../offline-CaLPeepB.js';
import '../rings-e2b4-8gI.js';

const onepoleFilter = defineProcessor({
  name: "onepole_filter",
  wasm: new URL("../../wasm/filters/onepole_filter.wasm", import.meta.url),
  params: [
    { name: "mode", default: 0, min: 0, max: 1, values: ["lowpass", "highpass"] },
    { name: "cutoff", default: 1e3, min: 1, max: 2e4, unit: "Hz" }
  ]
});
const { spec, load, render, live } = onepoleFilter;

export { live, load, onepoleFilter, render, spec };
