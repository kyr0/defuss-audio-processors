import { d as defineProcessor } from '../processor-CkuKXY3b.js';
import '../offline-Cso5SrRk.js';
import '../engine-DzR_yWgX.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-96zQJdNa.js';
import '../rings-Beh1ngaQ.js';

const delayLine = defineProcessor({
  name: "delay_line",
  wasm: new URL("../../wasm/effects/delay_line.wasm", import.meta.url),
  params: [{ name: "time", default: 0.25, min: 0, max: 60, unit: "s" }],
  capacity: { name: "maxTime", default: 2, max: 60 }
});
const { spec, load, render, live } = delayLine;

export { delayLine, live, load, render, spec };
