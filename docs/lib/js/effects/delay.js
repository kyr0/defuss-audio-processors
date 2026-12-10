import { d as defineProcessor } from '../processor-BQgGDFEd.js';
import '../offline-Xc1DnsRj.js';
import '../spec-Bbndk8nJ.js';
import '../rack-CYHbLovO.js';
import '../voice-BN2GhCh6.js';
import '../rings-Beh1ngaQ.js';

const delay = defineProcessor({
  name: "delay",
  wasm: new URL("../../wasm/effects/delay.wasm", import.meta.url),
  inputs: 2,
  outputs: 2,
  params: [
    { name: "wet", default: 0.3334, min: 0, max: 1 },
    { name: "frequency", default: 4, min: 0.01, max: 2e4, unit: "Hz" },
    { name: "frequencyAux", default: 4, min: 0.01, max: 2e4, unit: "Hz" },
    { name: "feedback", default: 0.5, min: -1, max: 1 },
    { name: "damping", default: 0, min: 0, max: 1 },
    {
      name: "style",
      default: 0,
      min: 0,
      max: 6,
      values: ["mono", "stereo", "pingPong", "midPingPong", "clampedDampened", "clampedUnfiltered", "unclampedUnfiltered"]
    },
    { name: "filterCutoff", default: 60, min: 8, max: 136, unit: "note" },
    { name: "filterSpread", default: 1, min: 0, max: 1 }
  ],
  capacity: { name: "maxTime", default: 4, max: 60 }
});
const { spec, load, render, live } = delay;

export { delay, live, load, render, spec };
