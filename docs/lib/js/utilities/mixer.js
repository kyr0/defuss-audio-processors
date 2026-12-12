import { d as defineProcessor } from '../processor-DKFhQ507.js';
import '../live-BORy8PKv.js';
import '../offline-VXfuVNh3.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-Bwm4_Iyk.js';
import '../curve-Dg1i1S5q.js';
import '../rack-Ch47PtQT.js';
import '../voice-BN2GhCh6.js';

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
