import { d as defineProcessor } from '../processor-BqWJ3tgZ.js';
import { O as OSCILLATOR_PARAMS } from '../oscillator-nBJH93TR.js';
import '../live-YbiKcUuE.js';
import '../offline-VXfuVNh3.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-DK5myeUe.js';
import '../curve-Dg1i1S5q.js';
import '../rack-Ch47PtQT.js';
import '../voice-BN2GhCh6.js';

const saw = defineProcessor({
  name: "saw",
  wasm: new URL("../../wasm/producers/saw.wasm", import.meta.url),
  inputs: 0,
  outputs: 1,
  params: [...OSCILLATOR_PARAMS, { name: "direction", default: 0, min: 0, max: 1, values: ["up", "down"] }]
});
const { spec, load, render, live } = saw;

export { live, load, render, saw, spec };
