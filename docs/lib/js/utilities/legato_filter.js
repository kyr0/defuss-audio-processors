import { d as defineProcessor } from '../processor-CJFzvYGf.js';
import '../offline-DEPWny7A.js';
import '../engine-CPoA2AI7.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-96zQJdNa.js';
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
