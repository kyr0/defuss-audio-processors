import { d as defineProcessor } from '../processor-CmgShDlP.js';
import '../offline-DEPWny7A.js';
import '../engine-CPoA2AI7.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-96zQJdNa.js';
import '../rings-Beh1ngaQ.js';

const portamentoSlope = defineProcessor({
  name: "portamento_slope",
  wasm: new URL("../../wasm/utilities/portamento_slope.wasm", import.meta.url),
  inputs: 0,
  outputs: 1,
  params: [
    { name: "target", default: 60, min: 0, max: 127, unit: "note" },
    { name: "source", default: 60, min: 0, max: 127, unit: "note" },
    { name: "time", default: 9765625e-10, min: 0, max: 16, unit: "s" },
    // Vital's 2^-10 s: no glide below 1 ms
    { name: "slope", default: 0, min: -8, max: 8 },
    { name: "scale", default: 0, min: 0, max: 1, values: ["off", "on"] },
    { name: "force", default: 0, min: 0, max: 1, values: ["off", "on"] },
    { name: "notesHeld", default: 1, min: 0, max: 128 },
    { name: "noteOn", default: 0, min: 0, max: 1 }
  ]
});
const { spec, load, render, live } = portamentoSlope;

export { live, load, portamentoSlope, render, spec };
