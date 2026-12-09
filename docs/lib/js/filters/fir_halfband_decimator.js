import { d as defineProcessor } from '../processor-Bsh1TmjY.js';
import '../offline-Crq_LDG7.js';
import '../spec-Bbv9TSF_.js';
import '../rings-Bq_Xbm7o.js';

const firHalfbandDecimator = defineProcessor({
  name: "fir_halfband_decimator",
  wasm: new URL("../../wasm/filters/fir_halfband_decimator.wasm", import.meta.url),
  params: []
});
const { spec, load, render, live } = firHalfbandDecimator;

export { firHalfbandDecimator, live, load, render, spec };
