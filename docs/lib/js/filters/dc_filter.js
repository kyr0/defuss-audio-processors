import { defineProcessor } from '../index.js';
import '../spec-Bbv9TSF_.js';
import '../offline-CaLPeepB.js';
import '../rings-BVcw92xz.js';

const dcFilter = defineProcessor({
  name: "dc_filter",
  wasm: new URL("../../wasm/filters/dc_filter.wasm", import.meta.url),
  params: []
});
const { spec, load, render, live } = dcFilter;

export { dcFilter, live, load, render, spec };
