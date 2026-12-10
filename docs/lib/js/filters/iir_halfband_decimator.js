import { d as defineProcessor } from '../processor-DPKXY9yF.js';
import '../offline-Xc1DnsRj.js';
import '../spec-Bbndk8nJ.js';
import '../rack-CLspu0Yq.js';
import '../voice-BN2GhCh6.js';
import '../rings-Beh1ngaQ.js';

const iirHalfbandDecimator = defineProcessor({
  name: "iir_halfband_decimator",
  wasm: new URL("../../wasm/filters/iir_halfband_decimator.wasm", import.meta.url),
  params: [{ name: "sharp", default: 0, min: 0, max: 1, values: ["off", "on"] }]
});
const { spec, load, render, live } = iirHalfbandDecimator;

export { iirHalfbandDecimator, live, load, render, spec };
