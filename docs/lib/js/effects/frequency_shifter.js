import { defineProcessor } from '../index.js';
import '../spec-Bbv9TSF_.js';
import '../offline-CaLPeepB.js';
import '../rings-e2b4-8gI.js';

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
