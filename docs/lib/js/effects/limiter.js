import { d as defineProcessor } from '../processor-DKFhQ507.js';
import '../live-BORy8PKv.js';
import '../offline-VXfuVNh3.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-Bwm4_Iyk.js';
import '../curve-Dg1i1S5q.js';
import '../rack-Ch47PtQT.js';
import '../voice-BN2GhCh6.js';

const limiter = defineProcessor({
  name: "limiter",
  wasm: new URL("../../wasm/effects/limiter.wasm", import.meta.url),
  inputs: 2,
  outputs: 2,
  params: [
    { name: "ceiling", default: -1, min: -60, max: 0, unit: "dBTP" },
    { name: "release", default: 0.1, min: 1e-3, max: 10, unit: "s" },
    { name: "gain", default: 0, min: -12, max: 24, unit: "dB" }
  ],
  capacity: { name: "lookahead", default: 5e-3, max: 0.5 },
  latency: (sampleRate, _params, lookahead) => limiterLatency(sampleRate, lookahead),
  /** gainReduction: the largest reduction of the gain it applied to the output since the last read (dB, positive = attenuation). */
  telemetry: [{ name: "gainReduction", unit: "dB" }]
});
const { spec, load, render, live } = limiter;
function limiterLatency(sampleRate, lookahead) {
  const f = Math.fround, frames = Math.floor(f(f(Math.min(0.5, Math.max(0, f(lookahead))) * f(sampleRate)) + 0.5));
  return Math.max(frames, f(sampleRate) >= 176400 ? 0 : 11);
}

export { limiter, limiterLatency, live, load, render, spec };
