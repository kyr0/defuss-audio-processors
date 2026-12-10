import { d as defineProcessor } from '../processor-CkuKXY3b.js';
import '../offline-Cso5SrRk.js';
import '../engine-DzR_yWgX.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-96zQJdNa.js';
import '../rings-Beh1ngaQ.js';

const sallenKeyFilter = defineProcessor({
  name: "sallen_key_filter",
  wasm: new URL("../../wasm/filters/sallen_key_filter.wasm", import.meta.url),
  params: [
    // Vital's filter cutoff: MIDI notes 8 to 136, default 60, in Hz as utils::midiNoteToFrequency computes them.
    { name: "cutoff", default: 261.6255798339844, min: 12.978272438049316, max: 21096.16015625, unit: "Hz" },
    { name: "resonance", default: 0.5, min: 0, max: 1 },
    { name: "drive", default: 0, min: 0, max: 36, unit: "dB" },
    { name: "blend", default: 0, min: 0, max: 2 },
    { name: "style", default: 0, min: 0, max: 4, values: ["12db", "24db", "notch swap", "dual notch band", "band peak notch"] },
    { name: "oversampling", default: 1, min: 0, max: 2, values: ["1x", "2x", "4x"] }
  ]
});
const { spec, load, render, live } = sallenKeyFilter;

export { live, load, render, sallenKeyFilter, spec };
