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
const modulated = (r, base, amount) => fromTurn(r, toTurn(r, base) + amount);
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
  /** The modulated parameters: the knob range a modulation amount turns in, and the latest amount. */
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
    this.ex.dap_set(param, mod ? modulated(mod.range, value, mod.amount) : value);
  }
  /** Starts (`range`) or ends (null) the modulation of `param`, now. The base is the value the parameter was last set
   * to; `initial` stands in for it if none was set (the spec's default or the creation value). Ending it sets the base,
   * the value set by now: a record due later still lands on its own frame, because records set bases in `process`.
   * Why the engine holds the base rather than its caller: only the engine knows which records are due, so a caller's
   * copy of the base moved early (plans/01-existing-processors-20261210-bfd26955.md A1). */
  modulate(param, range, initial) {
    if (!(param >= 0 && param < this.paramCount)) throw new RangeError(`parameter ${param} outside [0, ${this.paramCount})`);
    const base = Number.isNaN(this.bases[param]) ? initial : this.bases[param];
    if (range) this.mods.set(param, { range, amount: 0 });
    else this.mods.delete(param);
    this.set(param, base);
  }
  /** Moves a modulated parameter `amount` of its knob's turn from its base, from the next processed sample (a
   * non-finite amount counts as 0). Ignored for a parameter that is not modulated. */
  modulation(param, amount) {
    const mod = this.mods.get(param);
    if (!mod) return;
    mod.amount = Number.isFinite(amount) ? amount : 0;
    this.ex.dap_set(param, modulated(mod.range, this.bases[param], mod.amount));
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

export { Engine as E, MOD_STEP as M, fromTurn as f, modulated as m, toTurn as t };
