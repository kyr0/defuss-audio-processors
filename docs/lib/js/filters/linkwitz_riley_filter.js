import { d as defineProcessor } from '../processor-CkuKXY3b.js';
import '../offline-Cso5SrRk.js';
import '../engine-DzR_yWgX.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-96zQJdNa.js';
import '../rings-Beh1ngaQ.js';

const linkwitzRileyFilter = defineProcessor({
  name: "linkwitz_riley_filter",
  wasm: new URL("../../wasm/filters/linkwitz_riley_filter.wasm", import.meta.url),
  inputs: 2,
  outputs: 4,
  params: [{ name: "cutoff", default: 1e3, min: 20, max: 2e4, unit: "Hz" }]
});
const { spec, load, render, live } = linkwitzRileyFilter;

export { linkwitzRileyFilter, live, load, render, spec };
