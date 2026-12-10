import { d as defineProcessor } from '../processor-xUGoLVik.js';
import '../offline-Dqgk37bq.js';
import '../spec-Bbndk8nJ.js';
import '../rack-bSGUKsoI.js';
import '../voice-BN2GhCh6.js';
import '../rings-DeOlI-Em.js';

const linkwitzRileyFilter = defineProcessor({
  name: "linkwitz_riley_filter",
  wasm: new URL("../../wasm/filters/linkwitz_riley_filter.wasm", import.meta.url),
  inputs: 2,
  outputs: 4,
  params: [{ name: "cutoff", default: 1e3, min: 20, max: 2e4, unit: "Hz" }]
});
const { spec, load, render, live } = linkwitzRileyFilter;

export { linkwitzRileyFilter, live, load, render, spec };
