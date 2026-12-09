import { d as defineProcessor } from '../processor-Bo69mWtO.js';
import '../offline-Crq_LDG7.js';
import '../spec-Bbv9TSF_.js';
import '../rings-Ct_YhiAQ.js';

const iirHalfbandDecimator = defineProcessor({
  name: "iir_halfband_decimator",
  wasm: new URL("../../wasm/filters/iir_halfband_decimator.wasm", import.meta.url),
  params: [{ name: "sharp", default: 0, min: 0, max: 1, values: ["off", "on"] }]
});
const { spec, load, render, live } = iirHalfbandDecimator;

export { iirHalfbandDecimator, live, load, render, spec };
