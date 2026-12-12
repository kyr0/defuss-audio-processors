import { d as defineProcessor } from '../processor-DKFhQ507.js';
import '../live-BORy8PKv.js';
import '../offline-VXfuVNh3.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-Bwm4_Iyk.js';
import '../curve-Dg1i1S5q.js';
import '../rack-Ch47PtQT.js';
import '../voice-BN2GhCh6.js';

const reverb = defineProcessor({
  name: "reverb",
  wasm: new URL("../../wasm/effects/reverb.wasm", import.meta.url),
  inputs: 2,
  outputs: 2,
  params: [
    { name: "decay", default: 1, min: 0.1, max: 100, unit: "s" },
    { name: "preLowCutoff", default: 0, min: 0, max: 130, unit: "note" },
    { name: "preHighCutoff", default: 110, min: 0, max: 130, unit: "note" },
    { name: "lowCutoff", default: 0, min: 0, max: 130, unit: "note" },
    { name: "lowGain", default: 0, min: -24, max: 0, unit: "dB" },
    { name: "highCutoff", default: 90, min: 0, max: 130, unit: "note" },
    { name: "highGain", default: -1, min: -24, max: 0, unit: "dB" },
    { name: "chorusAmount", default: 0.05, min: 0, max: 1 },
    { name: "chorusFrequency", default: 0.25, min: 0, max: 16, unit: "Hz" },
    { name: "size", default: 0.5, min: 0, max: 1 },
    { name: "delay", default: 0, min: 0, max: 4, unit: "s" },
    { name: "wet", default: 0.25, min: 0, max: 1 }
  ],
  capacity: { name: "maxDelay", default: 1, max: 4 }
});
const { spec, load, render, live } = reverb;

export { live, load, render, reverb, spec };
