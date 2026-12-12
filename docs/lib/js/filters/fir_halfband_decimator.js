import { d as defineProcessor } from '../processor-CxasyaSN.js';
import '../offline-CW7qLl7o.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-DeOlI-Em.js';
import '../curve-Dg1i1S5q.js';
import '../rack-DcZp0YL6.js';
import '../voice-BN2GhCh6.js';

const firHalfbandDecimator = defineProcessor({
  name: "fir_halfband_decimator",
  wasm: new URL("../../wasm/filters/fir_halfband_decimator.wasm", import.meta.url),
  params: []
});
const { spec, load, render, live } = firHalfbandDecimator;

export { firHalfbandDecimator, live, load, render, spec };
