import { d as defineProcessor } from '../processor-DPKXY9yF.js';
import '../offline-Xc1DnsRj.js';
import '../spec-Bbndk8nJ.js';
import '../rack-CLspu0Yq.js';
import '../voice-BN2GhCh6.js';
import '../rings-Beh1ngaQ.js';

const peakMeter = defineProcessor({
  name: "peak_meter",
  wasm: new URL("../../wasm/utilities/peak_meter.wasm", import.meta.url),
  inputs: 2,
  outputs: 6,
  params: []
});
const { spec, load, render, live } = peakMeter;

export { live, load, peakMeter, render, spec };
