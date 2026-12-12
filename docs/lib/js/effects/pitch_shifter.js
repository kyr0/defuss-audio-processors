import { d as defineProcessor } from '../processor-DKFhQ507.js';
import '../live-BORy8PKv.js';
import '../offline-VXfuVNh3.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-Bwm4_Iyk.js';
import '../curve-Dg1i1S5q.js';
import '../rack-Ch47PtQT.js';
import '../voice-BN2GhCh6.js';

const pitchShifter = defineProcessor({
  name: "pitch_shifter",
  latency: (sampleRate) => pitchShifterLatency(sampleRate),
  wasm: new URL("../../wasm/effects/pitch_shifter.wasm", import.meta.url),
  params: [
    { name: "semitones", default: 0, min: -24, max: 24, unit: "st" },
    { name: "cents", default: 0, min: -100, max: 100, unit: "cents" },
    { name: "formant", default: 0, min: 0, max: 1, values: ["off", "on"] },
    { name: "mix", default: 1, min: 0, max: 1 },
    { name: "formantShift", default: 0, min: -12, max: 12, unit: "st" }
  ]
});
const { spec, load, render, live } = pitchShifter;
function pitchShifterLatency(sampleRate) {
  const target = Math.fround(sampleRate) * (2048 / 48e3);
  let n = 32;
  while (n * Math.SQRT2 < target) n *= 2;
  return n - 1;
}

export { live, load, pitchShifter, pitchShifterLatency, render, spec };
