import { d as defineProcessor } from '../processor-DKFhQ507.js';
import '../live-BORy8PKv.js';
import '../offline-VXfuVNh3.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-Bwm4_Iyk.js';
import '../curve-Dg1i1S5q.js';
import '../rack-Ch47PtQT.js';
import '../voice-BN2GhCh6.js';

const ratio = (band, kind, value) => ({ name: `${band}${kind}Ratio`, default: value, min: kind === "Upper" ? 0 : -1, max: 1 });
const threshold = (band, kind, value) => ({ name: `${band}${kind}Threshold`, default: value, min: -100, max: 12, unit: "dB" });
const multibandCompressor = defineProcessor({
  name: "multiband_compressor",
  wasm: new URL("../../wasm/effects/multiband_compressor.wasm", import.meta.url),
  params: [
    ratio("low", "Upper", 0.9),
    ratio("band", "Upper", 0.857),
    ratio("high", "Upper", 1),
    ratio("low", "Lower", 0.8),
    ratio("band", "Lower", 0.8),
    ratio("high", "Lower", 0.8),
    threshold("low", "Upper", -28),
    threshold("band", "Upper", -25),
    threshold("high", "Upper", -30),
    threshold("low", "Lower", -35),
    threshold("band", "Lower", -36),
    threshold("high", "Lower", -35),
    { name: "lowGain", default: 16.3, min: -30, max: 30, unit: "dB" },
    { name: "bandGain", default: 11.7, min: -30, max: 30, unit: "dB" },
    { name: "highGain", default: 16.3, min: -30, max: 30, unit: "dB" },
    { name: "attack", default: 0.5, min: 0, max: 1 },
    { name: "release", default: 0.5, min: 0, max: 1 },
    { name: "enabledBands", default: 0, min: 0, max: 3, values: ["multiband", "lowBand", "highBand", "singleBand"] },
    { name: "mix", default: 1, min: 0, max: 1 },
    { name: "lowCrossover", default: 120, min: 40, max: 1e3, unit: "Hz" },
    { name: "highCrossover", default: 2500, min: 1e3, max: 16e3, unit: "Hz" }
  ],
  telemetry: [
    { name: "lowGainReduction", unit: "dB" },
    { name: "bandGainReduction", unit: "dB" },
    { name: "highGainReduction", unit: "dB" },
    { name: "lowGainBoost", unit: "dB" },
    { name: "bandGainBoost", unit: "dB" },
    { name: "highGainBoost", unit: "dB" }
  ]
});
const { spec, load, render, live } = multibandCompressor;
const MULTIBAND_UNITY = {
  lowUpperRatio: 0,
  bandUpperRatio: 0,
  highUpperRatio: 0,
  lowLowerRatio: 0,
  bandLowerRatio: 0,
  highLowerRatio: 0,
  lowGain: 0,
  bandGain: 0,
  highGain: 0,
  mix: 1,
  enabledBands: 0,
  lowCrossover: 120,
  highCrossover: 2500
};
function multibandCrossovers(params) {
  const low = params.lowCrossover ?? 120, high = Math.max(params.highCrossover ?? 2500, 2 * low), layout = Math.round(params.enabledBands ?? 0);
  return { low: layout === 0 || layout === 1 ? low : null, high: layout === 0 || layout === 2 ? high : null };
}
function multibandTimes(params, sampleRate = 48e3) {
  const least = 5e3 / sampleRate, time = (base, knob) => Math.max(least, base * Math.exp(8 * knob - 4));
  const a = params.attack ?? 0.5, r = params.release ?? 0.5;
  return { attackMs: [time(2.8, a), time(1.4, a), time(0.7, a)], releaseMs: [time(40, r), time(28, r), time(15, r)] };
}

export { MULTIBAND_UNITY, live, load, multibandCompressor, multibandCrossovers, multibandTimes, render, spec };
