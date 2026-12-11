import { d as defineProcessor } from '../processor-CBgdGR8w.js';
import '../offline-aYTj2ogD.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-DeOlI-Em.js';
import '../curve-Dg1i1S5q.js';
import '../rack-C3ZuSYDl.js';
import '../voice-BN2GhCh6.js';

const plate = defineProcessor({
  name: "plate",
  wasm: new URL("../../wasm/effects/plate.wasm", import.meta.url),
  inputs: 1,
  outputs: 2,
  params: [
    { name: "predelay", default: 0.01, min: 0, max: 10, unit: "s" },
    { name: "decay", default: 2, min: 0.1, max: 100, unit: "s" },
    { name: "damping", default: 8e3, min: 10, max: 2e4, unit: "Hz" },
    { name: "bandwidth", default: 12e3, min: 10, max: 2e4, unit: "Hz" },
    { name: "modDepth", default: 0.54, min: 0, max: 2, unit: "ms" },
    { name: "modRate", default: 1, min: 0, max: 10, unit: "Hz" },
    { name: "mix", default: 1, min: 0, max: 1 }
  ],
  capacity: { name: "maxPredelay", default: 0.5, max: 10 }
});
const { spec, load, render, live } = plate;

export { live, load, plate, render, spec };
