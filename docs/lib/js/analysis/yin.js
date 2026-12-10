import { d as defineProcessor } from '../processor-BQgGDFEd.js';
import '../offline-Xc1DnsRj.js';
import '../spec-Bbndk8nJ.js';
import '../rack-CYHbLovO.js';
import '../voice-BN2GhCh6.js';
import '../rings-Beh1ngaQ.js';

const yin = defineProcessor({
  name: "yin",
  wasm: new URL("../../wasm/analysis/yin.wasm", import.meta.url),
  inputs: 1,
  outputs: 2,
  params: [
    { name: "fmin", default: 60, min: 20, max: 2e4, unit: "Hz" },
    { name: "fmax", default: 2e3, min: 20, max: 2e4, unit: "Hz" },
    { name: "threshold", default: 0.1, min: 0, max: 1 },
    { name: "hop", default: 0.01, min: 1e-3, max: 1, unit: "s" }
  ],
  capacity: { name: "window", default: 0.04, max: 0.5 }
});
const { spec, load, render, live } = yin;

export { live, load, render, spec, yin };
