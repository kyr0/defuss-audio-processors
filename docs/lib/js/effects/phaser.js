import { d as defineProcessor } from '../processor-DKFhQ507.js';
import '../live-BORy8PKv.js';
import '../offline-VXfuVNh3.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-Bwm4_Iyk.js';
import '../curve-Dg1i1S5q.js';
import '../rack-Ch47PtQT.js';
import '../voice-BN2GhCh6.js';

const phaser = defineProcessor({
  name: "phaser",
  wasm: new URL("../../wasm/effects/phaser.wasm", import.meta.url),
  inputs: 2,
  outputs: 2,
  params: [
    { name: "mix", default: 1, min: 0, max: 1 },
    { name: "rate", default: 0.125, min: 0, max: 20, unit: "Hz" },
    { name: "feedback", default: 0.5, min: 0, max: 1 },
    { name: "center", default: 80, min: 8, max: 136, unit: "note" },
    { name: "modDepth", default: 24, min: 0, max: 48, unit: "semitones" },
    { name: "phaseOffset", default: 0.33333333, min: 0, max: 1 },
    { name: "blend", default: 1, min: 0, max: 2 }
  ]
});
const { spec, load, render, live } = phaser;

export { live, load, phaser, render, spec };
