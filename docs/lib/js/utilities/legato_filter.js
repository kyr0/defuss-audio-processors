import { d as defineProcessor } from '../processor-BQgGDFEd.js';
import '../offline-Xc1DnsRj.js';
import '../spec-Bbndk8nJ.js';
import '../rack-CYHbLovO.js';
import '../voice-BN2GhCh6.js';
import '../rings-Beh1ngaQ.js';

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
