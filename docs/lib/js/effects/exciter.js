import { d as defineProcessor } from '../processor-DKFhQ507.js';
import '../live-BORy8PKv.js';
import '../offline-VXfuVNh3.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-Bwm4_Iyk.js';
import '../curve-Dg1i1S5q.js';
import '../rack-Ch47PtQT.js';
import '../voice-BN2GhCh6.js';

const exciter = defineProcessor({
  name: "exciter",
  wasm: new URL("../../wasm/effects/exciter.wasm", import.meta.url),
  params: [
    { name: "frequency", default: 3e3, min: 1e3, max: 16e3, unit: "Hz" },
    { name: "drive", default: 12, min: 0, max: 24, unit: "dB" },
    { name: "even", default: 0.3, min: 0, max: 1 },
    { name: "amount", default: 0.25, min: 0, max: 1 },
    { name: "listen", default: 0, min: 0, max: 1, values: ["off", "on"] },
    { name: "tone", default: 2e4, min: 1e3, max: 2e4, unit: "Hz" },
    { name: "oversampling", default: 1, min: 0, max: 1, values: ["1x", "2x"] }
  ]
});
const { spec, load, render, live } = exciter;

export { exciter, live, load, render, spec };
