import { d as defineProcessor } from '../processor-DKFhQ507.js';
import { T as TEMPO_NOTES } from '../tempo-BCaGSfCP.js';
import '../live-BORy8PKv.js';
import '../offline-VXfuVNh3.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-Bwm4_Iyk.js';
import '../curve-Dg1i1S5q.js';
import '../rack-Ch47PtQT.js';
import '../voice-BN2GhCh6.js';

const synthLfo = defineProcessor({
  name: "synth_lfo",
  wasm: new URL("../../wasm/modulators/synth_lfo.wasm", import.meta.url),
  inputs: 0,
  outputs: 2,
  params: [
    { name: "frequency", default: 2, min: 0, max: 1e3, unit: "Hz" },
    { name: "sync", default: 1, min: 0, max: 4, values: ["time", "tempo", "dotted", "triplet", "keytrack"] },
    { name: "tempo", default: 7, min: 0, max: 12, values: TEMPO_NOTES },
    { name: "bpm", default: 120, min: 1, max: 999, unit: "bpm" },
    { name: "note", default: 60, min: 0, max: 127, unit: "note" },
    { name: "mode", default: 0, min: 0, max: 5, values: ["trigger", "sync", "envelope", "sustainEnvelope", "loopPoint", "loopHold"] },
    { name: "phase", default: 0, min: 0, max: 1 },
    { name: "stereo", default: 0, min: -0.5, max: 0.5 },
    { name: "fade", default: 0, min: 0, max: 8, unit: "s" },
    { name: "delay", default: 0, min: 0, max: 4, unit: "s" },
    { name: "smoothMode", default: 1, min: 0, max: 1, values: ["off", "on"] },
    { name: "smoothTime", default: 0.0055242717, min: 0, max: 16, unit: "s" },
    // Vital's 2^-7.5 s
    { name: "shape", default: 1, min: 0, max: 6, values: ["linear", "triangle", "square", "sin", "sawUp", "sawDown", "custom"] },
    { name: "customPoints", default: 2, min: 1, max: 100 },
    { name: "customIndex", default: 0, min: 0, max: 99 },
    { name: "customX", default: 0, min: 0, max: 1 },
    { name: "customY", default: 0, min: 0, max: 1 },
    { name: "customPower", default: 0, min: -20, max: 20 },
    { name: "customSmooth", default: 0, min: 0, max: 1, values: ["off", "on"] },
    { name: "gate", default: 0, min: 0, max: 1, values: ["off", "on"] }
  ]
});
const { spec, load, render, live } = synthLfo;
function customShape(points, frame = 0, smooth = false) {
  if (points.length < 1 || points.length > 100) throw new RangeError("customShape: 1 to 100 points");
  const events = [{ frame, param: "customPoints", value: points.length }];
  points.forEach((p, i) => {
    events.push(
      { frame, param: "customIndex", value: i },
      { frame, param: "customX", value: p.x },
      { frame, param: "customY", value: p.y },
      { frame, param: "customPower", value: p.power ?? 0 }
    );
  });
  events.push({ frame, param: "customSmooth", value: smooth ? 1 : 0 }, { frame, param: "shape", value: 6 });
  return events;
}

export { customShape, live, load, render, spec, synthLfo };
