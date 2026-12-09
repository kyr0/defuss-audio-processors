import { d as defineProcessor } from '../processor-CJFzvYGf.js';
import '../offline-DEPWny7A.js';
import '../engine-CPoA2AI7.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-96zQJdNa.js';
import '../rings-Beh1ngaQ.js';

const exciter = defineProcessor({
  name: "exciter",
  wasm: new URL("../../wasm/effects/exciter.wasm", import.meta.url),
  params: [
    { name: "frequency", default: 3e3, min: 1e3, max: 16e3, unit: "Hz" },
    { name: "drive", default: 12, min: 0, max: 24, unit: "dB" },
    { name: "even", default: 0.3, min: 0, max: 1 },
    { name: "amount", default: 0.25, min: 0, max: 1 },
    { name: "listen", default: 0, min: 0, max: 1, values: ["off", "on"] },
    { name: "tone", default: 2e4, min: 1e3, max: 2e4, unit: "Hz" },
    { name: "oversampling", default: 1, min: 0, max: 1, values: ["1x", "2x"] }
  ]
});
const { spec, load, render, live } = exciter;

export { exciter, live, load, render, spec };
