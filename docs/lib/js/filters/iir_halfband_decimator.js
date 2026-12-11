import { d as defineProcessor } from '../processor-CBgdGR8w.js';
import '../offline-aYTj2ogD.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-DeOlI-Em.js';
import '../curve-Dg1i1S5q.js';
import '../rack-C3ZuSYDl.js';
import '../voice-BN2GhCh6.js';

const iirHalfbandDecimator = defineProcessor({
  name: "iir_halfband_decimator",
  wasm: new URL("../../wasm/filters/iir_halfband_decimator.wasm", import.meta.url),
  params: [{ name: "sharp", default: 0, min: 0, max: 1, values: ["off", "on"] }]
});
const { spec, load, render, live } = iirHalfbandDecimator;

export { iirHalfbandDecimator, live, load, render, spec };
