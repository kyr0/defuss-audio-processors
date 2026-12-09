import { d as defineProcessor } from '../processor-CmgShDlP.js';
import '../offline-DEPWny7A.js';
import '../engine-CPoA2AI7.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-96zQJdNa.js';
import '../rings-Beh1ngaQ.js';

const adaaSaturate = defineProcessor({
  name: "adaa_saturate",
  wasm: new URL("../../wasm/effects/adaa_saturate.wasm", import.meta.url),
  params: [
    { name: "shape", default: 0, min: 0, max: 2, values: ["tanh", "hard", "cubic"] },
    { name: "drive", default: 0, min: -24, max: 48, unit: "dB" },
    { name: "output", default: 0, min: -24, max: 24, unit: "dB" },
    { name: "mix", default: 1, min: 0, max: 1 },
    { name: "oversampling", default: 0, min: 0, max: 2, values: ["1x", "2x", "4x"] }
  ]
});
const { spec, load, render, live } = adaaSaturate;

export { adaaSaturate, live, load, render, spec };
