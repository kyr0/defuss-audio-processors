import { d as defineProcessor } from '../processor-UShfFi47.js';
import '../offline-Dqgk37bq.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-DeOlI-Em.js';
import '../rack-BFuYY15I.js';
import '../voice-BN2GhCh6.js';

const delayLine = defineProcessor({
  name: "delay_line",
  wasm: new URL("../../wasm/effects/delay_line.wasm", import.meta.url),
  params: [{ name: "time", default: 0.25, min: 0, max: 60, unit: "s" }],
  capacity: { name: "maxTime", default: 2, max: 60 }
});
const { spec, load, render, live } = delayLine;

export { delayLine, live, load, render, spec };
