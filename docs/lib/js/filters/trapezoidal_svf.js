import { d as defineProcessor } from '../processor-B9lt1KQ9.js';
import '../offline-Dqgk37bq.js';
import '../spec-Bbndk8nJ.js';
import '../rack-CN35i9QW.js';
import '../voice-BN2GhCh6.js';
import '../rings-DeOlI-Em.js';

const trapezoidalSvf = defineProcessor({
  name: "trapezoidal_svf",
  wasm: new URL("../../wasm/filters/trapezoidal_svf.wasm", import.meta.url),
  params: [
    {
      name: "mode",
      default: 0,
      min: 0,
      max: 7,
      values: ["lowpass", "highpass", "bandpass", "notch", "allpass", "bell", "lowshelf", "highshelf"]
    },
    { name: "cutoff", default: 1e3, min: 1, max: 2e4, unit: "Hz" },
    { name: "q", default: Math.SQRT1_2, min: 0.025, max: 40 },
    { name: "gain", default: 0, min: -48, max: 48, unit: "dB" }
  ]
});
const { spec, load, render, live } = trapezoidalSvf;

export { live, load, render, spec, trapezoidalSvf };
