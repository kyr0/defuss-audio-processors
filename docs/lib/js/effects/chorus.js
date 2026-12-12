import { d as defineProcessor } from '../processor-DKFhQ507.js';
import '../live-BORy8PKv.js';
import '../offline-VXfuVNh3.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-Bwm4_Iyk.js';
import '../curve-Dg1i1S5q.js';
import '../rack-Ch47PtQT.js';
import '../voice-BN2GhCh6.js';

const chorus = defineProcessor({
  name: "chorus",
  wasm: new URL("../../wasm/effects/chorus.wasm", import.meta.url),
  inputs: 2,
  outputs: 2,
  params: [
    { name: "wet", default: 0.5, min: 0, max: 1 },
    { name: "frequency", default: 0.125, min: 0.015625, max: 8, unit: "Hz" },
    { name: "feedback", default: 0.4, min: -0.95, max: 0.95 },
    { name: "filterCutoff", default: 60, min: 8, max: 136, unit: "note" },
    { name: "filterSpread", default: 1, min: 0, max: 1 },
    { name: "voices", default: 4, min: 1, max: 4 },
    { name: "modDepth", default: 0.5, min: 0, max: 1 },
    { name: "delay1", default: 1953125e-9, min: 9765625e-10, max: 0.02, unit: "s" },
    { name: "delay2", default: 78125e-7, min: 9765625e-10, max: 0.02, unit: "s" }
  ]
});
const { spec, load, render, live } = chorus;

export { chorus, live, load, render, spec };
