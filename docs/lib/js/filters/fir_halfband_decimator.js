import { d as defineProcessor } from '../processor-DjTa4kUr.js';
import '../offline-BMOTut6P.js';
import '../spec-Bbndk8nJ.js';
import '../rack-n46v95C5.js';
import '../voice-BN2GhCh6.js';
import '../rings-Beh1ngaQ.js';

const firHalfbandDecimator = defineProcessor({
  name: "fir_halfband_decimator",
  wasm: new URL("../../wasm/filters/fir_halfband_decimator.wasm", import.meta.url),
  params: []
});
const { spec, load, render, live } = firHalfbandDecimator;

export { firHalfbandDecimator, live, load, render, spec };
