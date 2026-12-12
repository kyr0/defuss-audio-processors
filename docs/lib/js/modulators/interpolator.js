import { d as defineProcessor } from '../processor-DKFhQ507.js';
import '../live-BORy8PKv.js';
import '../offline-VXfuVNh3.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-Bwm4_Iyk.js';
import '../curve-Dg1i1S5q.js';
import '../rack-Ch47PtQT.js';
import '../voice-BN2GhCh6.js';

const interpolator = defineProcessor({
  name: "interpolator",
  wasm: new URL("../../wasm/modulators/interpolator.wasm", import.meta.url),
  inputs: 1,
  outputs: 1,
  params: [
    { name: "value", default: 0, min: -1e6, max: 1e6 },
    { name: "time", default: 0.25, min: 0, max: 10, unit: "s" },
    { name: "curve", default: 0, min: -1, max: 1 },
    { name: "source", default: 0, min: 0, max: 1, values: ["value", "input"] }
  ]
});
const { spec, load, render, live } = interpolator;

export { interpolator, live, load, render, spec };
