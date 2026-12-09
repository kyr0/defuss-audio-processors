import { d as defineProcessor } from '../processor-Bo69mWtO.js';
import '../offline-Crq_LDG7.js';
import '../spec-Bbv9TSF_.js';
import '../rings-Ct_YhiAQ.js';

const dcFilter = defineProcessor({
  name: "dc_filter",
  wasm: new URL("../../wasm/filters/dc_filter.wasm", import.meta.url),
  params: []
});
const { spec, load, render, live } = dcFilter;

export { dcFilter, live, load, render, spec };
