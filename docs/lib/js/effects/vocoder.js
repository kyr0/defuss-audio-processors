import { d as defineProcessor } from '../processor-DKFhQ507.js';
import '../live-BORy8PKv.js';
import '../offline-VXfuVNh3.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-Bwm4_Iyk.js';
import '../curve-Dg1i1S5q.js';
import '../rack-Ch47PtQT.js';
import '../voice-BN2GhCh6.js';

const vocoder = defineProcessor({
  name: "vocoder",
  wasm: new URL("../../wasm/effects/vocoder.wasm", import.meta.url),
  inputs: 4,
  outputs: 2,
  params: [
    { name: "bands", default: 16, min: 8, max: 32 },
    { name: "lowFrequency", default: 100, min: 50, max: 1e3, unit: "Hz" },
    { name: "highFrequency", default: 8e3, min: 1e3, max: 16e3, unit: "Hz" },
    { name: "q", default: 1, min: 0.25, max: 4 },
    { name: "attack", default: 5e-3, min: 5e-4, max: 0.1, unit: "s" },
    { name: "release", default: 0.05, min: 5e-3, max: 0.5, unit: "s" },
    { name: "formantShift", default: 0, min: -12, max: 12, unit: "semitones" },
    { name: "flatten", default: 1, min: 0, max: 1 },
    { name: "unvoiced", default: 0.2, min: 0, max: 1 },
    { name: "mix", default: 1, min: 0, max: 1 },
    { name: "gain", default: 0, min: -24, max: 24, unit: "dB" }
  ]
});
const { spec, load, render, live } = vocoder;

export { live, load, render, spec, vocoder };
