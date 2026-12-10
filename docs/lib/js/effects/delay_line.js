import { d as defineProcessor } from '../processor-B-zAeVuM.js';
import '../offline-Xc1DnsRj.js';
import '../spec-Bbndk8nJ.js';
import '../rack-C2go4xUQ.js';
import '../voice-BN2GhCh6.js';
import '../rings-Beh1ngaQ.js';

const delayLine = defineProcessor({
  name: "delay_line",
  wasm: new URL("../../wasm/effects/delay_line.wasm", import.meta.url),
  params: [{ name: "time", default: 0.25, min: 0, max: 60, unit: "s" }],
  capacity: { name: "maxTime", default: 2, max: 60 }
});
const { spec, load, render, live } = delayLine;

export { delayLine, live, load, render, spec };
