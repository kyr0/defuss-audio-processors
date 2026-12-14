import { d as defineProcessor } from '../processor-BqWJ3tgZ.js';
import '../live-YbiKcUuE.js';
import '../offline-VXfuVNh3.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-DK5myeUe.js';
import '../curve-Dg1i1S5q.js';
import '../rack-Ch47PtQT.js';
import '../voice-BN2GhCh6.js';

const peakMeter = defineProcessor({
  name: "peak_meter",
  wasm: new URL("../../wasm/utilities/peak_meter.wasm", import.meta.url),
  inputs: 2,
  outputs: 6,
  params: []
});
const { spec, load, render, live } = peakMeter;

export { live, load, peakMeter, render, spec };
