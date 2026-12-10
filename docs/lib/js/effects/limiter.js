import { d as defineProcessor } from '../processor-CkuKXY3b.js';
import '../offline-Cso5SrRk.js';
import '../engine-DzR_yWgX.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-96zQJdNa.js';
import '../rings-Beh1ngaQ.js';

const limiter = defineProcessor({
  name: "limiter",
  wasm: new URL("../../wasm/effects/limiter.wasm", import.meta.url),
  inputs: 2,
  outputs: 2,
  params: [
    { name: "ceiling", default: -1, min: -60, max: 0, unit: "dBTP" },
    { name: "release", default: 0.1, min: 1e-3, max: 10, unit: "s" },
    { name: "gain", default: 0, min: -12, max: 24, unit: "dB" }
  ],
  capacity: { name: "lookahead", default: 5e-3, max: 0.5 }
});
const { spec, load, render, live } = limiter;

export { limiter, live, load, render, spec };
