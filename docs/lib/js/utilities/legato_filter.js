import { d as defineProcessor } from '../processor-mVTNGpSw.js';
import '../offline-aYTj2ogD.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-DeOlI-Em.js';
import '../curve-a6ipfXb0.js';
import '../rack-8YTk9i7b.js';
import '../voice-BN2GhCh6.js';

const legatoFilter = defineProcessor({
  name: "legato_filter",
  wasm: new URL("../../wasm/utilities/legato_filter.wasm", import.meta.url),
  inputs: 0,
  outputs: 1,
  params: [
    { name: "legato", default: 0, min: 0, max: 1, values: ["off", "on"] },
    { name: "trigger", default: 0, min: 0, max: 6, values: ["none", "idle", "on", "hold", "decay", "off", "kill"] }
  ]
});
const { spec, load, render, live } = legatoFilter;

export { legatoFilter, live, load, render, spec };
