import { d as defineProcessor } from '../processor-DKFhQ507.js';
import '../live-BORy8PKv.js';
import '../offline-VXfuVNh3.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-Bwm4_Iyk.js';
import '../curve-Dg1i1S5q.js';
import '../rack-Ch47PtQT.js';
import '../voice-BN2GhCh6.js';

const transientShaper = defineProcessor({
  name: "transient_shaper",
  wasm: new URL("../../wasm/effects/transient_shaper.wasm", import.meta.url),
  // wasm/effects/transient_shaper.c: E - A and R - E (dB, capped at 24), at the end of each process call
  telemetry: [{ name: "attackDifference", unit: "dB" }, { name: "sustainDifference", unit: "dB" }],
  params: [
    { name: "attack", default: 0, min: -1, max: 1 },
    { name: "sustain", default: 0, min: -1, max: 1 },
    { name: "speed", default: 0.02, min: 1e-3, max: 0.1, unit: "s" },
    { name: "length", default: 0.2, min: 0.02, max: 2, unit: "s" },
    { name: "output", default: 0, min: -24, max: 24, unit: "dB" },
    { name: "mix", default: 1, min: 0, max: 1 }
  ]
});
const { spec, load, render, live } = transientShaper;

export { live, load, render, spec, transientShaper };
