import { d as defineProcessor } from '../processor-mVTNGpSw.js';
import '../offline-aYTj2ogD.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-DeOlI-Em.js';
import '../curve-a6ipfXb0.js';
import '../rack-8YTk9i7b.js';
import '../voice-BN2GhCh6.js';

const distortion = defineProcessor({
  name: "distortion",
  wasm: new URL("../../wasm/effects/distortion.wasm", import.meta.url),
  params: [
    {
      name: "type",
      default: 0,
      min: 0,
      max: 5,
      values: ["softClip", "hardClip", "linearFold", "sinFold", "bitCrush", "downSample"]
    },
    { name: "drive", default: 0, min: -30, max: 30, unit: "dB" },
    { name: "oversampling", default: 1, min: 0, max: 2, values: ["1x", "2x", "4x"] }
  ]
});
const { spec, load, render, live } = distortion;

export { distortion, live, load, render, spec };
