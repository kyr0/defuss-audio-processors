import { d as defineProcessor } from '../processor-C2qzJE7_.js';
import { gate } from './gate.js';
import '../offline-aYTj2ogD.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-DeOlI-Em.js';
import '../curve-Dg1i1S5q.js';
import '../rack-oS0k60lm.js';
import '../voice-BN2GhCh6.js';

const sidechainGate = defineProcessor({
  name: "sidechain_gate",
  wasm: new URL("../../wasm/effects/sidechain_gate.wasm", import.meta.url),
  inputs: 4,
  outputs: 2,
  params: gate.spec.params,
  telemetry: [{ name: "gainReduction", unit: "dB" }, { name: "open", unit: "" }, { name: "holding", unit: "" }]
});
const { spec, load, render, live } = sidechainGate;

export { live, load, render, sidechainGate, spec };
