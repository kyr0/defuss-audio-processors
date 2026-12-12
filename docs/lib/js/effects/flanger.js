import { d as defineProcessor } from '../processor-DKFhQ507.js';
import '../live-BORy8PKv.js';
import '../offline-VXfuVNh3.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-Bwm4_Iyk.js';
import '../curve-Dg1i1S5q.js';
import '../rack-Ch47PtQT.js';
import '../voice-BN2GhCh6.js';

const flanger = defineProcessor({
  name: "flanger",
  wasm: new URL("../../wasm/effects/flanger.wasm", import.meta.url),
  inputs: 2,
  outputs: 2,
  params: [
    { name: "wet", default: 0.5, min: 0, max: 0.5 },
    { name: "frequency", default: 4, min: 0.03125, max: 4, unit: "Hz" },
    { name: "feedback", default: 0.5, min: -1, max: 1 },
    { name: "center", default: 64, min: 8, max: 136, unit: "note" },
    { name: "modDepth", default: 0.5, min: 0, max: 1 },
    { name: "phaseOffset", default: 0.33333333, min: 0, max: 1 }
  ]
});
const { spec, load, render, live } = flanger;

export { flanger, live, load, render, spec };
