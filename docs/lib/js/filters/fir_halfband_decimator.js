import { d as defineProcessor } from '../processor-YJFbiifq.js';
import '../offline-D-rvm5NB.js';
import '../engine-DzR_yWgX.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-96zQJdNa.js';
import '../rings-DeOlI-Em.js';

const firHalfbandDecimator = defineProcessor({
  name: "fir_halfband_decimator",
  wasm: new URL("../../wasm/filters/fir_halfband_decimator.wasm", import.meta.url),
  params: []
});
const { spec, load, render, live } = firHalfbandDecimator;

export { firHalfbandDecimator, live, load, render, spec };
