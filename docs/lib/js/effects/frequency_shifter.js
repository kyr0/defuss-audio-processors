import { d as defineProcessor } from '../processor-DKFhQ507.js';
import '../live-BORy8PKv.js';
import '../offline-VXfuVNh3.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-Bwm4_Iyk.js';
import '../curve-Dg1i1S5q.js';
import '../rack-Ch47PtQT.js';
import '../voice-BN2GhCh6.js';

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
