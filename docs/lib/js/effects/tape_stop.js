import { d as defineProcessor } from '../processor-Bsh1TmjY.js';
import '../offline-Crq_LDG7.js';
import '../spec-Bbv9TSF_.js';
import '../rings-Bq_Xbm7o.js';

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
