import { d as defineProcessor } from '../processor-DOQQCLBP.js';
import '../offline-Xc1DnsRj.js';
import '../spec-Bbndk8nJ.js';
import '../rack-BgE3H0rk.js';
import '../rings-Beh1ngaQ.js';

const firHalfbandDecimator = defineProcessor({
  name: "fir_halfband_decimator",
  wasm: new URL("../../wasm/filters/fir_halfband_decimator.wasm", import.meta.url),
  params: []
});
const { spec, load, render, live } = firHalfbandDecimator;

export { firHalfbandDecimator, live, load, render, spec };
