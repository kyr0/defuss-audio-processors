import { d as defineProcessor } from '../processor-BqWJ3tgZ.js';
import '../live-YbiKcUuE.js';
import '../offline-VXfuVNh3.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-DK5myeUe.js';
import '../curve-Dg1i1S5q.js';
import '../rack-Ch47PtQT.js';
import '../voice-BN2GhCh6.js';

const linkwitzRileyFilter = defineProcessor({
  name: "linkwitz_riley_filter",
  wasm: new URL("../../wasm/filters/linkwitz_riley_filter.wasm", import.meta.url),
  inputs: 2,
  outputs: 4,
  params: [{ name: "cutoff", default: 1e3, min: 20, max: 2e4, unit: "Hz" }]
});
const { spec, load, render, live } = linkwitzRileyFilter;

export { linkwitzRileyFilter, live, load, render, spec };
