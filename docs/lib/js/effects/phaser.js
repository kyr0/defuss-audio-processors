import { d as defineProcessor } from '../processor-CmgShDlP.js';
import '../offline-DEPWny7A.js';
import '../engine-CPoA2AI7.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-96zQJdNa.js';
import '../rings-Beh1ngaQ.js';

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
