import { d as defineProcessor } from '../processor-DKFhQ507.js';
import '../live-BORy8PKv.js';
import '../offline-VXfuVNh3.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-Bwm4_Iyk.js';
import '../curve-Dg1i1S5q.js';
import '../rack-Ch47PtQT.js';
import '../voice-BN2GhCh6.js';

const envelope = defineProcessor({
  name: "envelope",
  wasm: new URL("../../wasm/modulators/envelope.wasm", import.meta.url),
  inputs: 0,
  outputs: 1,
  params: [
    // Vital's quartic times: the stored defaults 0.1495 and 0.5476 to the fourth power.
    { name: "delay", default: 0, min: 0, max: 4, unit: "s" },
    { name: "attack", default: 49953366e-11, min: 0, max: 32, unit: "s" },
    { name: "hold", default: 0, min: 0, max: 4, unit: "s" },
    { name: "decay", default: 1, min: 0, max: 32, unit: "s" },
    { name: "sustain", default: 1, min: 0, max: 1 },
    { name: "release", default: 0.08991945, min: 0, max: 32, unit: "s" },
    { name: "attackPower", default: 0, min: -20, max: 20 },
    { name: "decayPower", default: -2, min: -20, max: 20 },
    { name: "releasePower", default: -2, min: -20, max: 20 },
    { name: "kill", default: 0, min: 0, max: 1 },
    { name: "gate", default: 0, min: 0, max: 1, values: ["off", "on"] }
  ]
});
const { spec, load, render, live } = envelope;

export { envelope, live, load, render, spec };
