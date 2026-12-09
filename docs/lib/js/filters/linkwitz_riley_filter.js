import { d as defineProcessor } from '../processor-Bsh1TmjY.js';
import '../offline-Crq_LDG7.js';
import '../spec-Bbv9TSF_.js';
import '../rings-Bq_Xbm7o.js';

const linkwitzRileyFilter = defineProcessor({
  name: "linkwitz_riley_filter",
  wasm: new URL("../../wasm/filters/linkwitz_riley_filter.wasm", import.meta.url),
  inputs: 2,
  outputs: 4,
  params: [{ name: "cutoff", default: 1e3, min: 20, max: 2e4, unit: "Hz" }]
});
const { spec, load, render, live } = linkwitzRileyFilter;

export { linkwitzRileyFilter, live, load, render, spec };
