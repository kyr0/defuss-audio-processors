import { defineProcessor } from '../index.js';
import '../spec-Bbv9TSF_.js';
import '../offline-CaLPeepB.js';
import '../rings-ORLYOZOX.js';

const peakMeter = defineProcessor({
  name: "peak_meter",
  wasm: new URL("../../wasm/utilities/peak_meter.wasm", import.meta.url),
  inputs: 2,
  outputs: 6,
  params: []
});
const { spec, load, render, live } = peakMeter;

export { live, load, peakMeter, render, spec };
