/** Synchronous driver of one Wasm processor instance, shared by offline rendering and the AudioWorklet. It must not
 * touch DOM or Node APIs: AudioWorkletGlobalScope has neither. VERIFIED: tests/runtime.test.ts gets the same samples
 * from random splits of process() calls as from one render. */

interface Exports {
  memory: WebAssembly.Memory;
  dap_init(sampleRate: number, channels: number, capacity: number): number;
  dap_block(): number;
  dap_param_count(): number;
  dap_input_channels(): number;
  dap_output_channels(): number;
  dap_input(channel: number): number;
  dap_output(channel: number): number;
  dap_set(param: number, value: number): void;
  dap_reset(): void;
  dap_process(offset: number, frames: number): void;
}

const ERRORS: Record<number, string> = {
  [-1]: 'already initialized',
  [-2]: 'sample rate or channel count out of range',
  [-3]: 'out of memory',
};

/** Pending control records, sorted by frame (stable), in preallocated arrays so the audio thread never allocates. */
const QUEUE = 1024;

export class Engine {
  /** Input buffers (one per input channel) inside Wasm memory; fill frames [0, n) before `process(n)`. */
  readonly inputs: Float32Array[];
  /** Output buffers inside Wasm memory; `process(n)` writes frames [0, n). */
  readonly outputs: Float32Array[];
  /** Largest `frames` one `process` call takes. */
  readonly block: number;
  readonly paramCount: number;
  /** Frames processed since creation: the stream clock that event frames refer to. */
  position = 0;
  private readonly ex: Exports;
  private readonly qFrame = new Float64Array(QUEUE);
  private readonly qCode = new Float64Array(QUEUE);
  private readonly qValue = new Float64Array(QUEUE);
  private head = 0;
  private tail = 0;

  constructor(module: WebAssembly.Module, sampleRate: number, channels: number, capacity = 0) {
    this.ex = new WebAssembly.Instance(module, {}).exports as unknown as Exports;
    const status = this.ex.dap_init(sampleRate, channels, capacity);
    if (status !== 0) throw new RangeError(`processor init failed: ${ERRORS[status] ?? status}`);
    this.block = this.ex.dap_block();
    this.paramCount = this.ex.dap_param_count();
    // Memory grows only inside dap_init, so these views stay valid for the instance's life.
    const view = (ptr: number) => new Float32Array(this.ex.memory.buffer, ptr, this.block);
    this.inputs = Array.from({ length: this.ex.dap_input_channels() }, (_, c) => view(this.ex.dap_input(c)));
    this.outputs = Array.from({ length: this.ex.dap_output_channels() }, (_, c) => view(this.ex.dap_output(c)));
  }

  /** Frame of the latest queued record, or -Infinity when none is queued. */
  get lastFrame(): number {
    return this.tail > this.head ? this.qFrame[this.tail - 1]! : -Infinity;
  }

  /** Records the queue can still take. */
  get free(): number {
    return QUEUE - (this.tail - this.head);
  }

  /** Applies a parameter now, between samples. */
  set(param: number, value: number): void {
    this.ex.dap_set(param, value);
  }

  /** Clears all internal state now. */
  reset(): void {
    this.ex.dap_reset();
  }

  /** Queues a record (code = param id, or RESET) for the sample at absolute `frame`; frame < position applies at the
   * next processed sample. Returns false when the queue is full. */
  schedule(frame: number, code: number, value: number): boolean {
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
    while (i > this.head && this.qFrame[i - 1]! > frame) i--;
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
  process(frames: number): void {
    if (!(frames >= 0 && frames <= this.block)) throw new RangeError(`frames ${frames} outside [0, ${this.block}]`);
    let done = 0;
    while (done < frames) {
      while (this.head < this.tail && this.qFrame[this.head]! <= this.position) {
        const code = this.qCode[this.head]!;
        if (code < 0) this.ex.dap_reset();
        else this.ex.dap_set(code, this.qValue[this.head]!);
        this.head++;
      }
      if (this.head === this.tail) this.head = this.tail = 0;
      const next = this.head < this.tail ? this.qFrame[this.head]! - this.position : Infinity;
      const n = Math.min(frames - done, next);
      this.ex.dap_process(done, n);
      done += n;
      this.position += n;
    }
  }
}
