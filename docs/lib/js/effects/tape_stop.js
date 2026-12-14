import { d as defineProcessor } from '../processor-BqWJ3tgZ.js';
import '../live-YbiKcUuE.js';
import '../offline-VXfuVNh3.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-DK5myeUe.js';
import '../curve-Dg1i1S5q.js';
import '../rack-Ch47PtQT.js';
import '../voice-BN2GhCh6.js';

const tapeStop = defineProcessor({
  name: "tape_stop",
  wasm: new URL("../../wasm/effects/tape_stop.wasm", import.meta.url),
  params: [
    { name: "stop", default: 0, min: 0, max: 1, values: ["off", "on"] },
    { name: "stopTime", default: 0.5, min: 0.05, max: 4, unit: "s" },
    { name: "startTime", default: 0.25, min: 0, max: 4, unit: "s" },
    { name: "curve", default: 0, min: -1, max: 1 }
  ]
});
const { spec, load, render, live } = tapeStop;

export { live, load, render, spec, tapeStop };
