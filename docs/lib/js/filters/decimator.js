import { d as defineProcessor } from '../processor-BT0zriBF.js';
import '../offline-aYTj2ogD.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-DeOlI-Em.js';
import '../curve-CknVdQtG.js';
import '../rack-DAz7w29s.js';
import '../voice-BN2GhCh6.js';

const decimator = defineProcessor({
  name: "decimator",
  wasm: new URL("../../wasm/filters/decimator.wasm", import.meta.url),
  params: [{ name: "oversampling", default: 1, min: 0, max: 3, values: ["1x", "2x", "4x", "8x"] }]
});
const { spec, load, render, live } = decimator;

export { decimator, live, load, render, spec };
