import { d as defineProcessor } from '../processor-DKFhQ507.js';
import '../live-BORy8PKv.js';
import '../offline-VXfuVNh3.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-Bwm4_Iyk.js';
import '../curve-Dg1i1S5q.js';
import '../rack-Ch47PtQT.js';
import '../voice-BN2GhCh6.js';

const band = (name, modes, cutoff, resonance) => [
  { name: `${name}Mode`, default: 0, min: 0, max: 1, values: modes },
  { name: `${name}Cutoff`, default: cutoff, min: 8, max: 136, unit: "note" },
  { name: `${name}Gain`, default: 0, min: -15, max: 15, unit: "dB" },
  { name: `${name}Resonance`, default: resonance, min: 0, max: 1 }
];
const equalizer = defineProcessor({
  name: "equalizer",
  wasm: new URL("../../wasm/effects/equalizer.wasm", import.meta.url),
  params: [
    ...band("low", ["shelf", "highPass"], 40, 0.1),
    ...band("band", ["peak", "notch"], 80, 0.2),
    ...band("high", ["shelf", "lowPass"], 100, 0.1)
  ]
});
const { spec, load, render, live } = equalizer;

export { equalizer, live, load, render, spec };
