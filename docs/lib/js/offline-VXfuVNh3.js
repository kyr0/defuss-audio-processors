import { p as paramId, R as RESET } from './spec-Bbndk8nJ.js';

const clamp01 = (x) => x < 0 ? 0 : x > 1 ? 1 : x;
function toTurn(r, value) {
  const { min, max, scale } = r;
  if (!(max > min)) return 0;
  if (scale.kind === "exponential" && min > 0) return clamp01(Math.log(Math.max(min, value) / min) / Math.log(max / min));
  const linear = clamp01((value - min) / (max - min));
  return scale.kind === "power" ? linear ** (1 / scale.exponent) : linear;
}
function fromTurn(r, turn) {
  const { min, max, scale } = r, t = clamp01(turn);
  if (scale.kind === "exponential" && min > 0) return min * (max / min) ** t;
  return min + (max - min) * (scale.kind === "power" ? t ** scale.exponent : t);
}
const modulated = (r, base, amount, depth = 0) => fromTurn(r, toTurn(r, base) * (1 - depth) + amount);
const MOD_STEP = 64;

const ERRORS = {
  [-1]: "already initialized",
  [-2]: "sample rate or channel count out of range",
  [-3]: "out of memory"
};
const QUEUE = 1024;
class Engine {
  /** Input buffers (one per input channel) inside Wasm memory; fill frames [0, n) before `process(n)`. */
  inputs;
  /** Output buffers inside Wasm memory; `process(n)` writes frames [0, n). */
  outputs;
  /** The module's readings (ProcessorSpec.telemetry), folded by the core since `clearTelemetry`; empty without any. */
  telemetry;
  /** Largest `frames` one `process` call takes. */
  block;
  paramCount;
  /** Frames processed since creation: the stream clock that event frames refer to. */
  position = 0;
  ex;
  qFrame = new Float64Array(QUEUE);
  qCode = new Float64Array(QUEUE);
  qValue = new Float64Array(QUEUE);
  head = 0;
  tail = 0;
  /** Each parameter's set value (its base), NaN until a set or a record reaches it. */
  bases;
  /** The modulated parameters: the knob range a modulation amount turns in, the latest amount, the value cables'
   * depth, and for an event parameter whether it is high (modulation.ts ModOptions). */
  mods = /* @__PURE__ */ new Map();
  constructor(module, sampleRate, channels, capacity = 0) {
    this.ex = new WebAssembly.Instance(module, {}).exports;
    const status = this.ex.dap_init(sampleRate, channels, capacity);
    if (status !== 0) throw new RangeError(`processor init failed: ${ERRORS[status] ?? status}`);
    this.block = this.ex.dap_block();
    this.paramCount = this.ex.dap_param_count();
    this.bases = new Float64Array(this.paramCount).fill(NaN);
    const view = (ptr) => new Float32Array(this.ex.memory.buffer, ptr, this.block);
    this.inputs = Array.from({ length: this.ex.dap_input_channels() }, (_, c) => view(this.ex.dap_input(c)));
    this.outputs = Array.from({ length: this.ex.dap_output_channels() }, (_, c) => view(this.ex.dap_output(c)));
    const ex = this.ex;
    this.telemetry = ex.dap_telemetry ? new Float32Array(ex.memory.buffer, ex.dap_telemetry(), ex.dap_telemetry_count()) : new Float32Array(0);
  }
  /** Starts every reading of `telemetry` again from 0. */
  clearTelemetry() {
    this.ex.dap_telemetry_clear?.();
  }
  /** Frame of the latest queued record, or -Infinity when none is queued. */
  get lastFrame() {
    return this.tail > this.head ? this.qFrame[this.tail - 1] : -Infinity;
  }
  /** Records the queue can still take. */
  get free() {
    return QUEUE - (this.tail - this.head);
  }
  /** Sets a parameter now, between samples: its value, or under modulation its base, which the amount then moves. */
  set(param, value) {
    if (param >= 0 && param < this.paramCount) this.bases[param] = value;
    const mod = this.mods.get(param);
    this.ex.dap_set(param, mod && !mod.event ? modulated(mod.range, value, mod.amount, mod.depth) : value);
  }
  /** Starts (`range`) or ends (null) the modulation of `param`, now. The base is the value the parameter was last set
   * to; `initial` stands in for it if none was set (the spec's default or the creation value). Ending it sets the base,
   * the value set by now: a record due later still lands on its own frame, because records set bases in `process`.
   * Why the engine holds the base rather than its caller: only the engine knows which records are due, so a caller's
   * copy of the base moved early (plans/01-existing-processors-20261210-bfd26955.md A1). */
  modulate(param, range, initial, o = {}) {
    if (!(param >= 0 && param < this.paramCount)) throw new RangeError(`parameter ${param} outside [0, ${this.paramCount})`);
    const base = Number.isNaN(this.bases[param]) ? initial : this.bases[param], was = this.mods.get(param);
    if (range) {
      const event = o.event ?? false;
      this.mods.set(param, { range, amount: was?.amount ?? 0, depth: o.depth ?? 0, event, high: event && (was?.high ?? false) });
      if (event) {
        this.bases[param] = base;
        return;
      }
    } else {
      this.mods.delete(param);
      if (was?.event) {
        if (was.high) this.ex.dap_set(param, 0);
        return;
      }
    }
    this.set(param, base);
  }
  /** Moves a modulated parameter `amount` of its knob's turn from its base, from the next processed sample (a
   * non-finite amount counts as 0). Ignored for a parameter that is not modulated. */
  modulation(param, amount) {
    const mod = this.mods.get(param);
    if (!mod) return;
    mod.amount = Number.isFinite(amount) ? amount : 0;
    const value = modulated(mod.range, this.bases[param], mod.amount, mod.depth);
    if (!mod.event) {
      this.ex.dap_set(param, value);
      return;
    }
    const high = value >= 0.5;
    if (high === mod.high) return;
    mod.high = high;
    this.ex.dap_set(param, high ? 1 : 0);
  }
  /** Copies a recording into a module that plays one (sample_source), replacing the one it holds; between `process`
   * calls it takes effect from the next frame. Its memory was reserved at init (the capacity), so the views stay
   * valid. A recording rejected for unequal channel lengths or for exceeding the capacity leaves the loaded one
   * playing; one the module rejects for its channel count or rate leaves none. */
  loadSample(sample) {
    const { dap_sample_buffer: at, dap_sample_load: take, memory } = this.ex;
    if (!at || !take) throw new RangeError("this processor takes no sample");
    const frames = sample.channels[0]?.length ?? 0;
    if (sample.channels.some((x) => x.length !== frames)) throw new RangeError("sample: channels of unequal length");
    sample.channels.forEach((x, c) => {
      const ptr = at(c, frames);
      if (!ptr) throw new RangeError(`sample: channel ${c} (${frames} frames) does not fit the processor's capacity`);
      new Float32Array(memory.buffer, ptr, frames).set(x);
    });
    if (take(sample.channels.length, frames, sample.sampleRate) !== 0)
      throw new RangeError(`sample: ${sample.channels.length} channel(s) at ${sample.sampleRate} Hz rejected`);
  }
  /** Clears all internal state now. */
  reset() {
    this.ex.dap_reset();
  }
  /** Queues a record (code = param id, or RESET) for the sample at absolute `frame`; frame < position applies at the
   * next processed sample. Returns false when the queue is full. */
  schedule(frame, code, value) {
    frame = Math.round(frame);
    if (this.tail === QUEUE) {
      if (this.head === 0) return false;
      this.qFrame.copyWithin(0, this.head, this.tail);
      this.qCode.copyWithin(0, this.head, this.tail);
      this.qValue.copyWithin(0, this.head, this.tail);
      this.tail -= this.head;
      this.head = 0;
    }
    let i = this.tail;
    while (i > this.head && this.qFrame[i - 1] > frame) i--;
    this.qFrame.copyWithin(i + 1, i, this.tail);
    this.qCode.copyWithin(i + 1, i, this.tail);
    this.qValue.copyWithin(i + 1, i, this.tail);
    this.qFrame[i] = frame;
    this.qCode[i] = code;
    this.qValue[i] = value;
    this.tail++;
    return true;
  }
  /** Processes frames [0, frames) of the buffers, splitting at queued records so each lands on its sample. */
  process(frames) {
    if (!(frames >= 0 && frames <= this.block)) throw new RangeError(`frames ${frames} outside [0, ${this.block}]`);
    let done = 0;
    while (done < frames) {
      while (this.head < this.tail && this.qFrame[this.head] <= this.position) {
        const code = this.qCode[this.head];
        if (code < 0) this.ex.dap_reset();
        else this.set(code, this.qValue[this.head]);
        this.head++;
      }
      if (this.head === this.tail) this.head = this.tail = 0;
      const next = this.head < this.tail ? this.qFrame[this.head] - this.position : Infinity;
      const n = Math.min(frames - done, next);
      this.ex.dap_process(done, n);
      done += n;
      this.position += n;
    }
  }
}

const modules = /* @__PURE__ */ new Map();
function load(spec) {
  const wasm = spec.wasm;
  if (!wasm) return Promise.reject(new Error(`${spec.name ?? "this processor"} runs in its own package's engine: it has no Wasm module (src/instrument.ts)`));
  const href = wasm.href;
  let module = modules.get(href);
  if (!module) {
    module = (async () => {
      if (wasm.protocol === "file:") {
        const fs = globalThis.process?.getBuiltinModule?.("node:fs/promises");
        if (!fs) throw new Error(`${href}: file: URLs need Node >= 22.3 or Bun`);
        return WebAssembly.compile(await fs.readFile(wasm));
      }
      const response = await fetch(wasm);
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
function sampleCapacity(frames, sampleRate) {
  const rate = Math.fround(sampleRate);
  let seconds = Math.fround(frames / rate);
  if (seconds * rate < frames) seconds = Math.fround(seconds * (1 + 2 ** -23));
  return seconds;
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
    engine.modulate(id, m.range ?? { min: p.min, max: p.max, scale: { kind: "linear" } }, options.params?.[name] ?? p.default, { event: m.event ?? false });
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

export { Engine as E, MOD_STEP as M, createEngine as a, capacitySeconds as c, fromTurn as f, load as l, modulated as m, render as r, sampleCapacity as s, toTurn as t };
