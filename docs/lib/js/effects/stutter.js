import { d as defineProcessor } from '../processor-DKFhQ507.js';
import '../live-BORy8PKv.js';
import '../offline-VXfuVNh3.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-Bwm4_Iyk.js';
import '../curve-Dg1i1S5q.js';
import '../rack-Ch47PtQT.js';
import '../voice-BN2GhCh6.js';

const stutter = defineProcessor({
  name: "stutter",
  wasm: new URL("../../wasm/effects/stutter.wasm", import.meta.url),
  params: [
    { name: "active", default: 0, min: 0, max: 1, values: ["off", "on"] },
    { name: "bpm", default: 128, min: 20, max: 999, unit: "bpm" },
    {
      name: "division",
      default: 3,
      min: 0,
      max: 8,
      values: ["1/2", "1/4", "1/8", "1/16", "1/32", "1/64", "1/8T", "1/16T", "1/32T"]
    },
    { name: "gate", default: 1, min: 0.1, max: 1 },
    { name: "decay", default: 0, min: 0, max: 12, unit: "dB" },
    { name: "fade", default: 2e-3, min: 5e-4, max: 0.02, unit: "s" },
    { name: "pitch", default: 0, min: -24, max: 24, unit: "st" },
    { name: "reverse", default: 0, min: 0, max: 1, values: ["off", "on"] }
  ]
});
const { spec, load, render, live } = stutter;

export { live, load, render, spec, stutter };
