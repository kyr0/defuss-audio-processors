import { d as defineProcessor } from '../processor-DKFhQ507.js';
import '../live-BORy8PKv.js';
import '../offline-VXfuVNh3.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-Bwm4_Iyk.js';
import '../curve-Dg1i1S5q.js';
import '../rack-Ch47PtQT.js';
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
  /** gainReduction: the largest reduction of the gain it applied since the last read (dB, positive = attenuation; the
   * range when closed); open and holding: 1 when the gate was open, or holding open past the close level, at the end
   * of a process call since the last read (wasm/effects/gate.c). */
  telemetry: [{ name: "gainReduction", unit: "dB" }, { name: "open", unit: "" }, { name: "holding", unit: "" }]
});
const { spec, load, render, live } = gate;

export { gate, live, load, render, spec };
