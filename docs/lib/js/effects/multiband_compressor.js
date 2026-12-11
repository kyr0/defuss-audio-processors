import { d as defineProcessor } from '../processor-BYDhju-G.js';
import '../offline-aYTj2ogD.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-DeOlI-Em.js';
import '../curve-Dg1i1S5q.js';
import '../rack-Mi_CPAe0.js';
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

export { live, load, multibandCompressor, render, spec };
