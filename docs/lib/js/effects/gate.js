import { d as defineProcessor } from '../processor-YJFbiifq.js';
import '../offline-D-rvm5NB.js';
import '../engine-DzR_yWgX.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-96zQJdNa.js';
import '../rings-DeOlI-Em.js';

const gate = defineProcessor({
  name: "gate",
  wasm: new URL("../../wasm/effects/gate.wasm", import.meta.url),
  params: [
    { name: "threshold", default: -40, min: -100, max: 0, unit: "dB" },
    { name: "hysteresis", default: 6, min: 0, max: 40, unit: "dB" },
    { name: "attack", default: 1e-3, min: 0, max: 1, unit: "s" },
    { name: "hold", default: 0.05, min: 0, max: 4, unit: "s" },
    { name: "release", default: 0.1, min: 0, max: 10, unit: "s" },
    { name: "range", default: -80, min: -100, max: 0, unit: "dB" },
    { name: "keyHighpass", default: 0, min: 0, max: 2e3, unit: "Hz" }
  ]
});
const { spec, load, render, live } = gate;

export { gate, live, load, render, spec };
