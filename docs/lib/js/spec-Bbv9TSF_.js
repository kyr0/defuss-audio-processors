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
  constructor(module, sampleRate, channels, capacity = 0) {
    this.ex = new WebAssembly.Instance(module, {}).exports;
    const status = this.ex.dap_init(sampleRate, channels, capacity);
    if (status !== 0) throw new RangeError(`processor init failed: ${ERRORS[status] ?? status}`);
    this.block = this.ex.dap_block();
    this.paramCount = this.ex.dap_param_count();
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
  /** Applies a parameter now, between samples. */
  set(param, value) {
    this.ex.dap_set(param, value);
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
        else this.ex.dap_set(code, this.qValue[this.head]);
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

const RESET = -1;
function paramId(spec, name, value) {
  const id = spec.params.findIndex((p) => p.name === name);
  if (id < 0) throw new RangeError(`${spec.name}: unknown parameter "${name}"`);
  if (!Number.isFinite(value)) throw new RangeError(`${spec.name}.${name}: value ${value} is not finite`);
  return id;
}
function ramp(param, from, to, start, frames, step = 32) {
  if (!(frames > 0) || !(step >= 1)) throw new RangeError("ramp: frames and step must be positive");
  const events = [];
  for (let t = 0; t < frames; t += step) events.push({ frame: start + t, param, value: from + (to - from) * t / frames });
  events.push({ frame: start + frames, param, value: to });
  return events;
}

export { Engine as E, RESET as R, paramId as p, ramp as r };
