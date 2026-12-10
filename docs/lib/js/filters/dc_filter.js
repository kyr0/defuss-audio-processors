import { d as defineProcessor } from '../processor-BQgGDFEd.js';
import '../offline-Xc1DnsRj.js';
import '../spec-Bbndk8nJ.js';
import '../rack-CYHbLovO.js';
import '../voice-BN2GhCh6.js';
import '../rings-Beh1ngaQ.js';

const dcFilter = defineProcessor({
  name: "dc_filter",
  wasm: new URL("../../wasm/filters/dc_filter.wasm", import.meta.url),
  params: []
});
const { spec, load, render, live } = dcFilter;

export { dcFilter, live, load, render, spec };
