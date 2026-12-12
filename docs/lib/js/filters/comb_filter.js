import { d as defineProcessor } from '../processor-DKFhQ507.js';
import '../live-BORy8PKv.js';
import '../offline-VXfuVNh3.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-Bwm4_Iyk.js';
import '../curve-Dg1i1S5q.js';
import '../rack-Ch47PtQT.js';
import '../voice-BN2GhCh6.js';

const combFilter = defineProcessor({
  name: "comb_filter",
  wasm: new URL("../../wasm/filters/comb_filter.wasm", import.meta.url),
  params: [
    {
      name: "style",
      default: 0,
      min: 0,
      max: 5,
      values: ["lowHighComb", "lowHighPositiveFlange", "lowHighNegativeFlange", "bandSpreadComb", "bandSpreadPositiveFlange", "bandSpreadNegativeFlange"]
    },
    // Vital's filter cutoff: MIDI notes 8 to 136, default 60, in Hz as utils::midiNoteToFrequency computes them.
    { name: "cutoff", default: 261.6255798339844, min: 12.978272438049316, max: 21096.16015625, unit: "Hz" },
    { name: "resonance", default: 0.5, min: 0, max: 1 },
    { name: "blend", default: 0, min: 0, max: 2 },
    // Vital's comb blend offset (0 to 84, default 42); -48 to 0 kept from this port, see c/filters/comb_filter.h.
    { name: "transpose", default: 42, min: -48, max: 84, unit: "st" }
  ]
});
const { spec, load, render, live } = combFilter;

export { combFilter, live, load, render, spec };
