import { M as MOD_STEP, E as Engine } from './engine-DzR_yWgX.js';
import { p as paramId, R as RESET } from './spec-Bbndk8nJ.js';

const modules = /* @__PURE__ */ new Map();
function load(spec) {
  const href = spec.wasm.href;
  let module = modules.get(href);
  if (!module) {
    module = (async () => {
      if (spec.wasm.protocol === "file:") {
        const fs = globalThis.process?.getBuiltinModule?.("node:fs/promises");
        if (!fs) throw new Error(`${href}: file: URLs need Node >= 22.3 or Bun`);
        return WebAssembly.compile(await fs.readFile(spec.wasm));
      }
      const response = await fetch(spec.wasm);
      if (!response.ok) throw new Error(`${href}: HTTP ${response.status}`);
      return WebAssembly.compile(await response.arrayBuffer());
    })();
    modules.set(href, module);
    module.catch(() => modules.delete(href));
  }
  return module;
}
function createEngine(spec, module, sampleRate, channels, params = {}, capacity) {
  const engine = new Engine(module, sampleRate, channels, capacitySeconds(spec, capacity));
  for (const [name, value] of Object.entries(params)) engine.set(paramId(spec, name, value), value);
  return engine;
}
function capacitySeconds(spec, capacity) {
  if (!spec.capacity) return 0;
  const seconds = capacity ?? spec.capacity.default;
  if (!(seconds >= 0 && seconds <= spec.capacity.max))
    throw new RangeError(`${spec.name}.${spec.capacity.name}: ${seconds} outside [0, ${spec.capacity.max}]`);
  return seconds;
}
function record(spec, e) {
  if (!Number.isFinite(e.frame)) throw new RangeError(`${spec.name}: event frame ${e.frame} is not a finite number`);
  const frame = Math.round(e.frame);
  if (e.reset === void 0) return { frame, code: paramId(spec, e.param, e.value), value: e.value };
  if (e.reset !== true || e.param !== void 0 || e.value !== void 0)
    throw new RangeError(`${spec.name}: a reset event is { frame, reset: true }, without param or value`);
  return { frame, code: RESET, value: 0 };
}
async function render(spec, options) {
  const { sampleRate } = options;
  const input = options.input ?? [];
  const generator = spec.inputs === 0;
  const length = generator ? options.frames ?? 0 : input[0]?.length ?? 0;
  if (generator && (input.length !== 0 || !(Number.isInteger(length) && length >= 0)))
    throw new RangeError(`${spec.name}: a generator takes no input and a whole number of frames`);
  if (generator && spec.outputs === void 0) throw new RangeError(`${spec.name}: a generator spec needs a fixed outputs count`);
  if (!generator && (input.length === 0 || input.some((c) => c.length !== length)))
    throw new RangeError(`${spec.name}: input needs at least one channel, all of equal length`);
  if (!generator && options.frames !== void 0) throw new RangeError(`${spec.name}: frames is only for generators`);
  if (spec.inputs !== void 0 && input.length !== spec.inputs)
    throw new RangeError(`${spec.name}: takes ${spec.inputs} input channel(s), got ${input.length}`);
  const channels = generator ? spec.outputs : input.length;
  const engine = createEngine(spec, await load(spec), sampleRate, channels, options.params, options.capacity);
  if (options.sample) engine.loadSample(options.sample);
  const mods = Object.entries(options.modulation ?? {}).map(([name, m]) => {
    const id = paramId(spec, name, 0), p = spec.params[id];
    engine.modulate(id, m.range ?? { min: p.min, max: p.max, scale: { kind: "linear" } }, options.params?.[name] ?? p.default);
    return { id, signal: m.signal };
  });
  const events = (options.events ?? []).map((e) => record(spec, e)).sort((a, b) => a.frame - b.frame);
  const total = length + Math.round(Math.max(0, options.tail ?? 0) * sampleRate);
  const output = engine.outputs.map(() => new Float32Array(total));
  let next = 0;
  const step = mods.length ? MOD_STEP : engine.block;
  for (let at = 0; at < total; at += step) {
    const n = Math.min(step, total - at);
    for (const { id, signal } of mods) if (signal.length) engine.modulation(id, signal[Math.min(at + n, signal.length) - 1]);
    while (next < events.length && events[next].frame < at + n) {
      const e = events[next++];
      if (!engine.schedule(e.frame, e.code, e.value)) throw new RangeError(`${spec.name}: too many events in one block`);
    }
    engine.inputs.forEach((buffer, c) => {
      const end = Math.min(at + n, length);
      if (at < end) buffer.set(input[c].subarray(at, end));
      buffer.fill(0, Math.max(0, end - at), n);
    });
    engine.process(n);
    engine.outputs.forEach((buffer, c) => output[c].set(buffer.subarray(0, n), at));
  }
  return output;
}

export { createEngine as a, capacitySeconds as c, load as l, render as r };
