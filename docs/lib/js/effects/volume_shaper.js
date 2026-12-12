import { d as defineProcessor } from '../processor-DKFhQ507.js';
import '../live-BORy8PKv.js';
import '../offline-VXfuVNh3.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-Bwm4_Iyk.js';
import '../curve-Dg1i1S5q.js';
import '../rack-Ch47PtQT.js';
import '../voice-BN2GhCh6.js';

const volumeShaper = defineProcessor({
  name: "volume_shaper",
  wasm: new URL("../../wasm/effects/volume_shaper.wasm", import.meta.url),
  params: [
    { name: "bpm", default: 128, min: 20, max: 999, unit: "bpm" },
    {
      name: "division",
      default: 2,
      min: 0,
      max: 9,
      values: ["1/16", "1/8", "1/4", "1/2", "1/1", "2/1", "4/1", "1/16T", "1/8T", "1/4T"]
    },
    { name: "depth", default: 1, min: 0, max: 1 },
    { name: "shape", default: 0, min: 0, max: 5, values: ["duck", "pump", "rampUp", "rampDown", "gate", "custom"] },
    { name: "phase", default: 0, min: 0, max: 1 },
    { name: "edge", default: 2e-3, min: 5e-4, max: 0.05, unit: "s" },
    { name: "customPoints", default: 3, min: 1, max: 100 },
    { name: "customIndex", default: 0, min: 0, max: 99 },
    { name: "customX", default: 0, min: 0, max: 1 },
    { name: "customY", default: 0, min: 0, max: 1 },
    { name: "customPower", default: 0, min: -20, max: 20 },
    { name: "customSmooth", default: 1, min: 0, max: 1, values: ["off", "on"] },
    { name: "position", default: 0, min: 0, max: 16, unit: "beats" }
  ]
});
const { spec, load, render, live } = volumeShaper;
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
  events.push({ frame, param: "customSmooth", value: smooth ? 1 : 0 }, { frame, param: "shape", value: 5 });
  return events;
}

export { customShape, live, load, render, spec, volumeShaper };
