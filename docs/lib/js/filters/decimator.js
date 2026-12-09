import { d as defineProcessor } from '../processor-Bo69mWtO.js';
import '../offline-Crq_LDG7.js';
import '../spec-Bbv9TSF_.js';
import '../rings-Ct_YhiAQ.js';

const decimator = defineProcessor({
  name: "decimator",
  wasm: new URL("../../wasm/filters/decimator.wasm", import.meta.url),
  params: [{ name: "oversampling", default: 1, min: 0, max: 3, values: ["1x", "2x", "4x", "8x"] }]
});
const { spec, load, render, live } = decimator;

export { decimator, live, load, render, spec };
