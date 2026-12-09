import { d as defineProcessor } from '../processor-CJFzvYGf.js';
import '../offline-DEPWny7A.js';
import '../engine-CPoA2AI7.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-96zQJdNa.js';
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
