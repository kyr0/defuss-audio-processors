import { d as defineProcessor } from '../processor-BT0zriBF.js';
import '../offline-aYTj2ogD.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-DeOlI-Em.js';
import '../curve-CknVdQtG.js';
import '../rack-DAz7w29s.js';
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
