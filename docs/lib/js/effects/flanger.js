import { d as defineProcessor } from '../processor-DjTa4kUr.js';
import '../offline-BMOTut6P.js';
import '../spec-Bbndk8nJ.js';
import '../rack-n46v95C5.js';
import '../voice-BN2GhCh6.js';
import '../rings-Beh1ngaQ.js';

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
