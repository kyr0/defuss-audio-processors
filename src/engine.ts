/** Synchronous driver of one Wasm processor instance, shared by offline rendering and the AudioWorklet. It must not
 * touch DOM or Node APIs: AudioWorkletGlobalScope has neither. VERIFIED: tests/runtime.test.ts gets the same samples
 * from random splits of process() calls as from one render. */

import { modulated, type ModOptions, type ParamRange } from './modulation.ts';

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
  /** Only in modules that play a recording (sample_source): where channel `channel` goes, 0 if it does not fit. */
  dap_sample_buffer?(channel: number, frames: number): number;
  /** Takes the recording written at dap_sample_buffer; 0 on success. */
  dap_sample_load?(channels: number, frames: number, sampleRate: number): number;
  /** Only in modules with telemetry (wasm/abi.h): where its readings are, how many, and a call that zeroes them. */
  dap_telemetry?(): number;
  dap_telemetry_count?(): number;
  dap_telemetry_clear?(): void;
}

/** A recording as Web Audio delivers it (AudioBuffer.getChannelData, an AudioWorklet input): planar float32 PCM, one
 * array per channel, at the recording's own sample rate. */
export interface Recording {
  readonly sampleRate: number;
  readonly channels: readonly Float32Array[];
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
  /** The module's readings (ProcessorSpec.telemetry), folded by the core since `clearTelemetry`; empty without any. */
  readonly telemetry: Float32Array;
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
  /** Each parameter's set value (its base), NaN until a set or a record reaches it. */
  private readonly bases: Float64Array;
  /** The modulated parameters: the knob range a modulation amount turns in, the latest amount, the value cables'
   * depth, and for an event parameter whether it is high (modulation.ts ModOptions). */
  private readonly mods = new Map<number, { range: ParamRange; amount: number; depth: number; event: boolean; high: boolean }>();

  constructor(module: WebAssembly.Module, sampleRate: number, channels: number, capacity = 0) {
    this.ex = new WebAssembly.Instance(module, {}).exports as unknown as Exports;
    const status = this.ex.dap_init(sampleRate, channels, capacity);
    if (status !== 0) throw new RangeError(`processor init failed: ${ERRORS[status] ?? status}`);
    this.block = this.ex.dap_block();
    this.paramCount = this.ex.dap_param_count();
    this.bases = new Float64Array(this.paramCount).fill(NaN);
    // Memory grows only inside dap_init, so these views stay valid for the instance's life.
    const view = (ptr: number) => new Float32Array(this.ex.memory.buffer, ptr, this.block);
    this.inputs = Array.from({ length: this.ex.dap_input_channels() }, (_, c) => view(this.ex.dap_input(c)));
    this.outputs = Array.from({ length: this.ex.dap_output_channels() }, (_, c) => view(this.ex.dap_output(c)));
    const ex = this.ex;
    this.telemetry = ex.dap_telemetry ? new Float32Array(ex.memory.buffer, ex.dap_telemetry(), ex.dap_telemetry_count!()) : new Float32Array(0);
  }

  /** Starts every reading of `telemetry` again from 0. */
  clearTelemetry(): void {
    this.ex.dap_telemetry_clear?.();
  }

  /** Frame of the latest queued record, or -Infinity when none is queued. */
  get lastFrame(): number {
    return this.tail > this.head ? this.qFrame[this.tail - 1]! : -Infinity;
  }

  /** Records the queue can still take. */
  get free(): number {
    return QUEUE - (this.tail - this.head);
  }

  /** Sets a parameter now, between samples: its value, or under modulation its base, which the amount then moves. */
  set(param: number, value: number): void {
    if (param >= 0 && param < this.paramCount) this.bases[param] = value;
    const mod = this.mods.get(param);
    // an event parameter's set is an event of its own (a button), whatever its cables do
    this.ex.dap_set(param, mod && !mod.event ? modulated(mod.range, value, mod.amount, mod.depth) : value);
  }

  /** Starts (`range`) or ends (null) the modulation of `param`, now. The base is the value the parameter was last set
   * to; `initial` stands in for it if none was set (the spec's default or the creation value). Ending it sets the base,
   * the value set by now: a record due later still lands on its own frame, because records set bases in `process`.
   * Why the engine holds the base rather than its caller: only the engine knows which records are due, so a caller's
   * copy of the base moved early (plans/01-existing-processors-20261210-bfd26955.md A1). */
  modulate(param: number, range: ParamRange | null, initial: number, o: ModOptions = {}): void {
    if (!(param >= 0 && param < this.paramCount)) throw new RangeError(`parameter ${param} outside [0, ${this.paramCount})`);
    const base = Number.isNaN(this.bases[param]!) ? initial : this.bases[param]!, was = this.mods.get(param);
    if (range) {
      const event = o.event ?? false;
      // a changed modulation keeps the amount it read last and whether its event is high, until the next reading
      this.mods.set(param, { range, amount: was?.amount ?? 0, depth: o.depth ?? 0, event, high: event && (was?.high ?? false) });
      // an event parameter is written only on a change: a write of its base now would be an event
      if (event) { this.bases[param] = base; return; }
    } else {
      this.mods.delete(param);
      // an event held high by its cables falls when they go (a gate's note-off), and the base is not written again
      if (was?.event) { if (was.high) this.ex.dap_set(param, 0); return; }
    }
    this.set(param, base);
  }

  /** Moves a modulated parameter `amount` of its knob's turn from its base, from the next processed sample (a
   * non-finite amount counts as 0). Ignored for a parameter that is not modulated. */
  modulation(param: number, amount: number): void {
    const mod = this.mods.get(param);
    if (!mod) return;
    mod.amount = Number.isFinite(amount) ? amount : 0;
    const value = modulated(mod.range, this.bases[param]!, mod.amount, mod.depth);
    if (!mod.event) { this.ex.dap_set(param, value); return; }
    const high = value >= 0.5;
    if (high === mod.high) return;
    mod.high = high;
    this.ex.dap_set(param, high ? 1 : 0);
  }

  /** Copies a recording into a module that plays one (sample_source), replacing the one it holds; between `process`
   * calls it takes effect from the next frame. Its memory was reserved at init (the capacity), so the views stay
   * valid. A recording rejected for unequal channel lengths or for exceeding the capacity leaves the loaded one
   * playing; one the module rejects for its channel count or rate leaves none. */
  loadSample(sample: Recording): void {
    const { dap_sample_buffer: at, dap_sample_load: take, memory } = this.ex;
    if (!at || !take) throw new RangeError('this processor takes no sample');
    const frames = sample.channels[0]?.length ?? 0;
    // Checked before any channel is staged, because staging unloads the playing recording. The module refuses a
    // channel 0 too long for its capacity before unloading.
    if (sample.channels.some((x) => x.length !== frames)) throw new RangeError('sample: channels of unequal length');
    sample.channels.forEach((x, c) => {
      const ptr = at(c, frames);
      if (!ptr) throw new RangeError(`sample: channel ${c} (${frames} frames) does not fit the processor's capacity`);
      new Float32Array(memory.buffer, ptr, frames).set(x);
    });
    if (take(sample.channels.length, frames, sample.sampleRate) !== 0)
      throw new RangeError(`sample: ${sample.channels.length} channel(s) at ${sample.sampleRate} Hz rejected`);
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
        else this.set(code, this.qValue[this.head]!);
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
