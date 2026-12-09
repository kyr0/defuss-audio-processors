import { d as defineProcessor } from '../processor-CmgShDlP.js';
import '../offline-DEPWny7A.js';
import '../engine-CPoA2AI7.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-96zQJdNa.js';
import '../rings-Beh1ngaQ.js';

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
