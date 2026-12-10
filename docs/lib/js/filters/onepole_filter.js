import { d as defineProcessor } from '../processor-mVTNGpSw.js';
import '../offline-aYTj2ogD.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-DeOlI-Em.js';
import '../curve-a6ipfXb0.js';
import '../rack-8YTk9i7b.js';
import '../voice-BN2GhCh6.js';

const onepoleFilter = defineProcessor({
  name: "onepole_filter",
  wasm: new URL("../../wasm/filters/onepole_filter.wasm", import.meta.url),
  params: [
    { name: "mode", default: 0, min: 0, max: 1, values: ["lowpass", "highpass"] },
    { name: "cutoff", default: 1e3, min: 1, max: 2e4, unit: "Hz" }
  ]
});
const { spec, load, render, live } = onepoleFilter;

export { live, load, onepoleFilter, render, spec };
