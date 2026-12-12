import { d as defineProcessor } from '../processor-DKFhQ507.js';
import '../live-BORy8PKv.js';
import '../offline-VXfuVNh3.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-Bwm4_Iyk.js';
import '../curve-Dg1i1S5q.js';
import '../rack-Ch47PtQT.js';
import '../voice-BN2GhCh6.js';

const PATTERN = [1, 0, 1, 1, 0, 1, 1, 0, 1, 0, 1, 1, 0, 1, 0, 1];
const stepGate = defineProcessor({
  name: "step_gate",
  wasm: new URL("../../wasm/modulators/step_gate.wasm", import.meta.url),
  inputs: 0,
  outputs: 2,
  params: [
    { name: "bpm", default: 128, min: 20, max: 999, unit: "bpm" },
    { name: "division", default: 2, min: 0, max: 6, values: ["1/4", "1/8", "1/16", "1/32", "1/8T", "1/16T", "1/32T"] },
    { name: "steps", default: 16, min: 1, max: 32 },
    { name: "length", default: 0.5, min: 0.05, max: 1 },
    { name: "swing", default: 0, min: 0, max: 0.75 },
    { name: "attack", default: 2e-3, min: 0, max: 0.05, unit: "s" },
    { name: "release", default: 0.01, min: 0, max: 0.2, unit: "s" },
    { name: "depth", default: 1, min: 0, max: 1 },
    { name: "stereo", default: 0, min: 0, max: 31 },
    ...Array.from({ length: 32 }, (_, i) => ({ name: `step${i + 1}`, default: PATTERN[i % 16], min: 0, max: 1 })),
    { name: "restart", default: 0, min: 0, max: 1 }
  ]
});
const { spec, load, render, live } = stepGate;
function stepPattern(levels, frame = 0) {
  if (levels.length < 1 || levels.length > 32) throw new RangeError("stepPattern: 1 to 32 levels");
  return [{ frame, param: "steps", value: levels.length }, ...levels.map((value, i) => ({ frame, param: `step${i + 1}`, value }))];
}

export { live, load, render, spec, stepGate, stepPattern };
