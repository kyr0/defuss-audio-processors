import { d as defineProcessor } from '../processor-DKFhQ507.js';
import '../live-BORy8PKv.js';
import '../offline-VXfuVNh3.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-Bwm4_Iyk.js';
import '../curve-Dg1i1S5q.js';
import '../rack-Ch47PtQT.js';
import '../voice-BN2GhCh6.js';

const delayLine = defineProcessor({
  name: "delay_line",
  wasm: new URL("../../wasm/effects/delay_line.wasm", import.meta.url),
  params: [{ name: "time", default: 0.25, min: 0, max: 60, unit: "s" }],
  capacity: { name: "maxTime", default: 2, max: 60 }
});
const { spec, load, render, live } = delayLine;

export { delayLine, live, load, render, spec };
