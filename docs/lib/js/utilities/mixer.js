import { d as defineProcessor } from '../processor-BqN9ZsAh.js';
import '../offline-Xc1DnsRj.js';
import '../spec-Bbndk8nJ.js';
import '../rack-P_rRZOCe.js';
import '../voice-BN2GhCh6.js';
import '../rings-Beh1ngaQ.js';

const slot = (k) => ({ name: `in${k}`, default: k === 1 ? 2 : 0, min: 0, max: 2, values: ["off", "mono", "stereo"] });
const mixer = defineProcessor({
  name: "mixer",
  wasm: new URL("../../wasm/utilities/mixer.wasm", import.meta.url),
  inputs: 16,
  outputs: 2,
  params: [
    { name: "mode", default: 0, min: 0, max: 2, values: ["auto", "mono", "stereo"] },
    ...[1, 2, 3, 4, 5, 6, 7, 8].map(slot)
  ]
});
const { spec, load, render, live } = mixer;

export { live, load, mixer, render, spec };
