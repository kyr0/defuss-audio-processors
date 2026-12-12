import { d as defineProcessor } from '../processor-DKFhQ507.js';
import '../live-BORy8PKv.js';
import '../offline-VXfuVNh3.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-Bwm4_Iyk.js';
import '../curve-Dg1i1S5q.js';
import '../rack-Ch47PtQT.js';
import '../voice-BN2GhCh6.js';

const sidechainCompressor = defineProcessor({
  name: "sidechain_compressor",
  latency: (sampleRate, params) => sidechainLatency(sampleRate, params.lookahead ?? 0),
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
    { name: "lookahead", default: 0, min: 0, max: 0.01, unit: "s" },
    { name: "detector", default: 0, min: 0, max: 1, values: ["peak", "rms"] },
    { name: "listen", default: 0, min: 0, max: 1, values: ["off", "on"] }
  ],
  /** gainReduction: the largest reduction the detector asked for since the last read (dB, positive = attenuation), before
   * makeup and mix, after attack and release. */
  telemetry: [{ name: "gainReduction", unit: "dB" }]
});
const { spec, load, render, live } = sidechainCompressor;
function sidechainLatency(sampleRate, lookahead) {
  const f = Math.fround;
  return Math.floor(f(f(Math.min(0.01, Math.max(0, f(lookahead))) * f(sampleRate)) + 0.5));
}

export { live, load, render, sidechainCompressor, sidechainLatency, spec };
