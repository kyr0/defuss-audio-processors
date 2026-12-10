import { d as defineProcessor } from '../processor-CkuKXY3b.js';
import '../offline-Cso5SrRk.js';
import '../engine-DzR_yWgX.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-96zQJdNa.js';
import '../rings-Beh1ngaQ.js';

const frequencyShifter = defineProcessor({
  name: "frequency_shifter",
  wasm: new URL("../../wasm/effects/frequency_shifter.wasm", import.meta.url),
  inputs: 2,
  outputs: 2,
  params: [
    { name: "shift", default: 0, min: -2e3, max: 2e3, unit: "Hz" },
    { name: "mode", default: 0, min: 0, max: 1, values: ["shift", "ring"] },
    { name: "mix", default: 1, min: 0, max: 1 },
    { name: "feedback", default: 0, min: 0, max: 0.95 },
    { name: "spread", default: 0, min: 0, max: 1 }
  ]
});
const { spec, load, render, live } = frequencyShifter;

export { frequencyShifter, live, load, render, spec };
