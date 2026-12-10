import { d as defineProcessor } from '../processor-YJFbiifq.js';
import '../offline-D-rvm5NB.js';
import '../engine-DzR_yWgX.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-96zQJdNa.js';
import '../rings-DeOlI-Em.js';

const sidechainCompressor = defineProcessor({
  name: "sidechain_compressor",
  wasm: new URL("../../wasm/effects/sidechain_compressor.wasm", import.meta.url),
  inputs: 4,
  outputs: 2,
  params: [
    { name: "threshold", default: -24, min: -60, max: 0, unit: "dB" },
    { name: "ratio", default: 4, min: 1, max: 100 },
    { name: "knee", default: 6, min: 0, max: 24, unit: "dB" },
    { name: "attack", default: 2e-3, min: 0, max: 0.5, unit: "s" },
    { name: "release", default: 0.15, min: 0, max: 2, unit: "s" },
    { name: "keyHighpass", default: 20, min: 20, max: 2e3, unit: "Hz" },
    { name: "source", default: 0, min: 0, max: 1, values: ["external", "internal"] },
    { name: "makeup", default: 0, min: 0, max: 24, unit: "dB" },
    { name: "mix", default: 1, min: 0, max: 1 },
    { name: "lookahead", default: 0, min: 0, max: 0.01, unit: "s" }
  ]
});
const { spec, load, render, live } = sidechainCompressor;

export { live, load, render, sidechainCompressor, spec };
