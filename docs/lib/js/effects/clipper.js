import { d as defineProcessor } from '../processor-BYDhju-G.js';
import '../offline-aYTj2ogD.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-DeOlI-Em.js';
import '../curve-Dg1i1S5q.js';
import '../rack-Mi_CPAe0.js';
import '../voice-BN2GhCh6.js';

const clipper = defineProcessor({
  name: "clipper",
  latency: (sampleRate, params) => clipperLatency(sampleRate, params),
  wasm: new URL("../../wasm/effects/clipper.wasm", import.meta.url),
  params: [
    { name: "drive", default: 0, min: 0, max: 24, unit: "dB" },
    { name: "ceiling", default: 0, min: -24, max: 0, unit: "dBFS" },
    { name: "knee", default: 0, min: 0, max: 1 },
    { name: "oversampling", default: 2, min: 0, max: 3, values: ["1x", "2x", "4x", "8x"] },
    { name: "safety", default: 1, min: 0, max: 1, values: ["off", "on"] },
    { name: "output", default: 0, min: -24, max: 24, unit: "dB" },
    { name: "mix", default: 1, min: 0, max: 1 },
    { name: "delta", default: 0, min: 0, max: 1, values: ["off", "on"] }
  ]
});
const { spec, load, render, live } = clipper;
function clipperLatency(sampleRate, params = {}) {
  const safety = (params.safety ?? 1) >= 0.5, stages = Math.min(3, Math.max(0, Math.floor((params.oversampling ?? 2) + 0.5)));
  return safety && stages > 0 ? Math.max(1, Math.floor(Math.fround(sampleRate) * 1e-3 + 0.5)) : 0;
}

export { clipper, clipperLatency, live, load, render, spec };
