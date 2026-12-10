import { d as defineProcessor } from '../processor-T7yCnQJT.js';
import '../offline-Xc1DnsRj.js';
import '../spec-Bbndk8nJ.js';
import '../rack-C_oiKCOE.js';
import '../rings-Beh1ngaQ.js';

const dcFilter = defineProcessor({
  name: "dc_filter",
  wasm: new URL("../../wasm/filters/dc_filter.wasm", import.meta.url),
  params: []
});
const { spec, load, render, live } = dcFilter;

export { dcFilter, live, load, render, spec };
