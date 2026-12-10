import { d as defineProcessor } from '../processor-B9lt1KQ9.js';
import '../offline-Dqgk37bq.js';
import '../spec-Bbndk8nJ.js';
import '../rack-CN35i9QW.js';
import '../voice-BN2GhCh6.js';
import '../rings-DeOlI-Em.js';

const formantFilter = defineProcessor({
  name: "formant_filter",
  wasm: new URL("../../wasm/filters/formant_filter.wasm", import.meta.url),
  params: [
    { name: "x", default: 0.5, min: 0, max: 1 },
    { name: "y", default: 0.5, min: 0, max: 1 },
    { name: "transpose", default: 0, min: -12, max: 12, unit: "semitones" },
    { name: "resonance", default: 0.85, min: 0, max: 1 },
    { name: "spread", default: 0, min: -1, max: 1 },
    { name: "style", default: 0, min: 0, max: 1, values: ["aiuo", "aoie"] }
  ]
});
const { spec, load, render, live } = formantFilter;

export { formantFilter, live, load, render, spec };
