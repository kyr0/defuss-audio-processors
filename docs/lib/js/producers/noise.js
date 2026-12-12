import { d as defineProcessor } from '../processor-DKFhQ507.js';
import '../live-BORy8PKv.js';
import '../offline-VXfuVNh3.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-Bwm4_Iyk.js';
import '../curve-Dg1i1S5q.js';
import '../rack-Ch47PtQT.js';
import '../voice-BN2GhCh6.js';

const noise = defineProcessor({
  name: "noise",
  wasm: new URL("../../wasm/producers/noise.wasm", import.meta.url),
  inputs: 0,
  outputs: 2,
  params: [
    { name: "color", default: 0, min: 0, max: 5, values: ["white", "pink", "brown", "blue", "violet", "velvet"] },
    { name: "level", default: -20, min: -120, max: 0, unit: "dB" },
    { name: "seed", default: 0, min: 0, max: 16777215 },
    { name: "density", default: 2e3, min: 1, max: 96e3, unit: "Hz" },
    { name: "correlation", default: 0, min: -1, max: 1 }
  ]
});
const { spec, load, render, live } = noise;
const NOISE_PRESETS = {
  "pink bed": { color: 1, level: -40, correlation: 0 },
  rumble: { color: 2, level: -30, correlation: 0.5 },
  air: { color: 3, level: -48, correlation: 0 },
  "mono wash": { color: 0, level: -30, correlation: 1 },
  crackle: { color: 5, level: -36, density: 300, correlation: 0 }
};

export { NOISE_PRESETS, live, load, noise, render, spec };
