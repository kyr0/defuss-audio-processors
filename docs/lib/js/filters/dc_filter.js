import { d as defineProcessor } from '../processor-B9lt1KQ9.js';
import '../offline-Dqgk37bq.js';
import '../spec-Bbndk8nJ.js';
import '../rack-CN35i9QW.js';
import '../voice-BN2GhCh6.js';
import '../rings-DeOlI-Em.js';

const dcFilter = defineProcessor({
  name: "dc_filter",
  wasm: new URL("../../wasm/filters/dc_filter.wasm", import.meta.url),
  params: []
});
const { spec, load, render, live } = dcFilter;

export { dcFilter, live, load, render, spec };
