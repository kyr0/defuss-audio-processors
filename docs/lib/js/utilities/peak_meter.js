import { d as defineProcessor } from '../processor-CmgShDlP.js';
import '../offline-DEPWny7A.js';
import '../engine-CPoA2AI7.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-96zQJdNa.js';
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
