import { d as defineProcessor } from '../processor-DKFhQ507.js';
import { T as TEMPO_NOTES } from '../tempo-BCaGSfCP.js';
import '../live-BORy8PKv.js';
import '../offline-VXfuVNh3.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-Bwm4_Iyk.js';
import '../curve-Dg1i1S5q.js';
import '../rack-Ch47PtQT.js';
import '../voice-BN2GhCh6.js';

const randomLfo = defineProcessor({
  name: "random_lfo",
  wasm: new URL("../../wasm/modulators/random_lfo.wasm", import.meta.url),
  inputs: 0,
  outputs: 2,
  params: [
    { name: "frequency", default: 2, min: 0, max: 1e3, unit: "Hz" },
    { name: "sync", default: 1, min: 0, max: 4, values: ["time", "tempo", "dotted", "triplet", "keytrack"] },
    { name: "tempo", default: 8, min: 0, max: 12, values: TEMPO_NOTES },
    { name: "bpm", default: 120, min: 1, max: 999, unit: "bpm" },
    { name: "note", default: 60, min: 0, max: 127, unit: "note" },
    { name: "style", default: 0, min: 0, max: 3, values: ["perlin", "sampleAndHold", "sinInterpolate", "lorenz"] },
    { name: "stereo", default: 0, min: 0, max: 1, values: ["off", "on"] },
    { name: "clockSync", default: 0, min: 0, max: 1, values: ["off", "on"] },
    { name: "seed", default: 0, min: 0, max: 16777215 },
    { name: "noteOn", default: 0, min: 0, max: 1 }
  ]
});
const { spec, load, render, live } = randomLfo;

export { live, load, randomLfo, render, spec };
