import { d as defineProcessor } from '../processor-YJFbiifq.js';
import '../offline-D-rvm5NB.js';
import '../engine-DzR_yWgX.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-96zQJdNa.js';
import '../rings-DeOlI-Em.js';

const tapeStop = defineProcessor({
  name: "tape_stop",
  wasm: new URL("../../wasm/effects/tape_stop.wasm", import.meta.url),
  params: [
    { name: "stop", default: 0, min: 0, max: 1, values: ["off", "on"] },
    { name: "stopTime", default: 0.5, min: 0.05, max: 4, unit: "s" },
    { name: "startTime", default: 0.25, min: 0, max: 4, unit: "s" },
    { name: "curve", default: 0, min: -1, max: 1 }
  ]
});
const { spec, load, render, live } = tapeStop;

export { live, load, render, spec, tapeStop };
