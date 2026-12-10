import { d as defineProcessor } from '../processor-BT0zriBF.js';
import '../offline-aYTj2ogD.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-DeOlI-Em.js';
import '../curve-CknVdQtG.js';
import '../rack-DAz7w29s.js';
import '../voice-BN2GhCh6.js';

const gate = defineProcessor({
  name: "gate",
  wasm: new URL("../../wasm/effects/gate.wasm", import.meta.url),
  params: [
    { name: "threshold", default: -40, min: -100, max: 0, unit: "dB" },
    { name: "hysteresis", default: 6, min: 0, max: 40, unit: "dB" },
    { name: "attack", default: 1e-3, min: 0, max: 1, unit: "s" },
    { name: "hold", default: 0.05, min: 0, max: 4, unit: "s" },
    { name: "release", default: 0.1, min: 0, max: 10, unit: "s" },
    { name: "range", default: -80, min: -100, max: 0, unit: "dB" },
    { name: "keyHighpass", default: 0, min: 0, max: 2e3, unit: "Hz" },
    { name: "mode", default: 0, min: 0, max: 1, values: ["gate", "expander"] },
    { name: "ratio", default: 2, min: 1, max: 10 }
  ],
  /** gainReduction: the largest reduction of the gain it applied since the last read (dB, positive = attenuation; the range when closed). */
  telemetry: [{ name: "gainReduction", unit: "dB" }]
});
const { spec, load, render, live } = gate;

export { gate, live, load, render, spec };
