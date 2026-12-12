import { d as defineProcessor } from '../processor-DKFhQ507.js';
import '../live-BORy8PKv.js';
import '../offline-VXfuVNh3.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-Bwm4_Iyk.js';
import '../curve-Dg1i1S5q.js';
import '../rack-Ch47PtQT.js';
import '../voice-BN2GhCh6.js';

const iirHalfbandDecimator = defineProcessor({
  name: "iir_halfband_decimator",
  wasm: new URL("../../wasm/filters/iir_halfband_decimator.wasm", import.meta.url),
  params: [{ name: "sharp", default: 0, min: 0, max: 1, values: ["off", "on"] }]
});
const { spec, load, render, live } = iirHalfbandDecimator;

export { iirHalfbandDecimator, live, load, render, spec };
