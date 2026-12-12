import { d as defineProcessor } from '../processor-DKFhQ507.js';
import '../live-BORy8PKv.js';
import '../offline-VXfuVNh3.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-Bwm4_Iyk.js';
import '../curve-Dg1i1S5q.js';
import '../rack-Ch47PtQT.js';
import '../voice-BN2GhCh6.js';

const sidechainEq = defineProcessor({
  name: "sidechain_eq",
  wasm: new URL("../../wasm/effects/sidechain_eq.wasm", import.meta.url),
  inputs: 4,
  outputs: 2,
  params: [
    { name: "type", default: 0, min: 0, max: 2, values: ["bell", "lowShelf", "highShelf"] },
    { name: "frequency", default: 100, min: 20, max: 2e4, unit: "Hz" },
    { name: "q", default: 1, min: 0.1, max: 10 },
    { name: "gain", default: 0, min: -24, max: 24, unit: "dB" },
    { name: "threshold", default: -30, min: -60, max: 0, unit: "dB" },
    { name: "ratio", default: 4, min: 1, max: 20 },
    { name: "range", default: -12, min: -24, max: 24, unit: "dB" },
    { name: "attack", default: 2e-3, min: 0, max: 0.5, unit: "s" },
    { name: "release", default: 0.08, min: 0, max: 2, unit: "s" },
    { name: "detectorFrequency", default: 0, min: 0, max: 2e4, unit: "Hz" },
    { name: "detectorQ", default: 2, min: 0.1, max: 10 },
    { name: "listen", default: 0, min: 0, max: 1, values: ["off", "on"] },
    { name: "source", default: 0, min: 0, max: 1, values: ["external", "internal"] },
    { name: "mode", default: 0, min: 0, max: 1, values: ["split", "wideband"] }
  ]
});
const { spec, load, render, live } = sidechainEq;

export { live, load, render, sidechainEq, spec };
