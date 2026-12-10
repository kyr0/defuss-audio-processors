import { d as defineProcessor } from '../processor-DPKXY9yF.js';
import '../offline-Xc1DnsRj.js';
import '../spec-Bbndk8nJ.js';
import '../rack-CLspu0Yq.js';
import '../voice-BN2GhCh6.js';
import '../rings-Beh1ngaQ.js';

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
