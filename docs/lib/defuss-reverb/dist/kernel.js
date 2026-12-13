import { specs } from "./bank.js";
const parameterIds = Object.fromEntries(specs.map((p, i) => [p.name, i]));
function parameterId(name, value) {
  if (!Object.hasOwn(parameterIds, name) || !Number.isFinite(value))
    throw new RangeError("Invalid reverb parameter " + name);
  return parameterIds[name];
}
class Kernel {
  dsp;
  input;
  output;
  wet;
  constructor(module, sampleRate, channels = 2, params = {}) {
    const d = new WebAssembly.Instance(module, {}).exports;
    const err = d.dap_init(sampleRate, channels, 0);
    if (err) throw new RangeError("Reverb initialization failed (" + err + ")");
    this.dsp = d;
    const views = (count, ptr) => Array.from({ length: count }, (_, i) => new Float32Array(d.memory.buffer, ptr(i), 256));
    this.input = views(channels, d.dap_input);
    this.output = views(2, d.dap_output);
    this.wet = views(2, d.dap_wet);
    for (const [name, value] of Object.entries(params)) d.dap_set(parameterId(name, value), value);
  }
  set(name, value) {
    this.dsp.dap_set(parameterId(name, value), value);
  }
}
export {
  Kernel,
  parameterId,
  parameterIds
};
