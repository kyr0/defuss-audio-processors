import { d as defineProcessor } from '../processor-DKFhQ507.js';
import '../live-BORy8PKv.js';
import '../offline-VXfuVNh3.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-Bwm4_Iyk.js';
import '../curve-Dg1i1S5q.js';
import '../rack-Ch47PtQT.js';
import '../voice-BN2GhCh6.js';

const FREQUENCIES = [50, 120, 300, 700, 1600, 3600, 8e3, 15e3];
const PARAMETRIC_EQ_TYPES = ["off", "bell", "lowShelf", "highShelf", "lowCut", "highCut", "notch", "bandPass"];
const PARAMETRIC_EQ_CHANNELS = ["stereo", "mid", "side", "left", "right"];
const band = (k, frequency) => [
  { name: `b${k}Type`, default: 0, min: 0, max: 7, values: PARAMETRIC_EQ_TYPES },
  { name: `b${k}Frequency`, default: frequency, min: 20, max: 2e4, unit: "Hz" },
  { name: `b${k}Gain`, default: 0, min: -24, max: 24, unit: "dB" },
  { name: `b${k}Q`, default: Math.SQRT1_2, min: 0.1, max: 18 },
  { name: `b${k}Slope`, default: 1, min: 0, max: 3, values: ["12 dB/oct", "24 dB/oct", "36 dB/oct", "48 dB/oct"] }
];
const parametricEq = defineProcessor({
  name: "parametric_eq",
  wasm: new URL("../../wasm/effects/parametric_eq.wasm", import.meta.url),
  // b<k>Channel after all bands' other fields, so the ids of 5c848f2's 40 parameters stay
  params: [
    ...FREQUENCIES.flatMap((frequency, i) => band(i + 1, frequency)),
    ...FREQUENCIES.map((_, i) => ({ name: `b${i + 1}Channel`, default: 0, min: 0, max: 4, values: PARAMETRIC_EQ_CHANNELS }))
  ]
});
const { spec, load, render, live } = parametricEq;

export { PARAMETRIC_EQ_CHANNELS, PARAMETRIC_EQ_TYPES, live, load, parametricEq, render, spec };
