import { d as defineProcessor } from '../processor-Bo69mWtO.js';
import '../offline-Crq_LDG7.js';
import '../spec-Bbv9TSF_.js';
import '../rings-Ct_YhiAQ.js';

const transientShaper = defineProcessor({
  name: "transient_shaper",
  wasm: new URL("../../wasm/effects/transient_shaper.wasm", import.meta.url),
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
