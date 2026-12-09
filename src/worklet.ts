/** AudioWorklet module. The DSP processor is data-driven: it consumes whatever its input rings hold, as far as its
 * output rings have room, and never invents or drops a sample. Only the two graph bridges follow the audio clock: the
 * input bridge drops a quantum its rings cannot take, the output bridge plays silence for frames its rings lack.
 * VERIFIED: make e2e finds live output equal to offline output in Chromium 151, including under a 2,501-record ramp. */
import { RingBuffer } from 'ringbuf.js';
import { Engine } from './engine.ts';
import {
  DSP, GRAPH_INPUT, GRAPH_OUTPUT, type DspOptions, type GraphInputOptions, type GraphOutputOptions, type SampleMessage,
  type SampleReply,
} from './protocol.ts';
import { CLOSED, RECORD } from './rings.ts';

declare const sampleRate: number;
declare class AudioWorkletProcessor {
  constructor(options?: unknown);
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: new (options: { processorOptions: never }) => AudioWorkletProcessor): void;

const f32 = (sab: SharedArrayBuffer) => new RingBuffer(sab, Float32Array);
const MAX_FRAMES = 8192;
/** Frames a generator (a module without input rings) makes per callback: one render quantum, so it follows the audio
 * clock instead of filling its output rings ahead of the graph. */
const QUANTUM = 128;

class DspProcessor extends AudioWorkletProcessor {
  private readonly engine: Engine;
  private readonly input: RingBuffer[];
  private readonly output: RingBuffer[];
  private readonly control: RingBuffer;
  private readonly status: Float64Array;
  private readonly records = new Float64Array(64 * RECORD);

  constructor({ processorOptions: o }: { processorOptions: DspOptions }) {
    super();
    this.engine = new Engine(o.module, sampleRate, o.channels, o.capacity);
    if (o.sample) this.engine.loadSample(o.sample);
    for (const [id, value] of o.params) this.engine.set(id, value);
    this.input = o.input.map(f32);
    this.output = o.output.map(f32);
    this.control = new RingBuffer(o.control, Float64Array);
    this.status = new Float64Array(o.status);
    // Port messages run on the audio thread between two process() calls, so a new recording lands between quanta.
    this.port.onmessage = ({ data }: MessageEvent<SampleMessage>) => this.port.postMessage(this.load(data.sample));
  }

  /** Engine.loadSample with its outcome as the reply Live.loadSample waits for. */
  private load(sample: SampleMessage['sample']): SampleReply {
    try {
      this.engine.loadSample(sample);
      return { frame: this.engine.position };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  }

  process(): boolean {
    const { engine } = this, started = Date.now();
    // At most MAX_FRAMES per quantum, so a burst in the input rings cannot stall the audio thread.
    for (let budget = this.input.length ? MAX_FRAMES : QUANTUM; budget > 0; ) {
      let n = Math.min(engine.block, budget);
      for (const r of this.input) n = Math.min(n, r.available_read());
      for (const r of this.output) n = Math.min(n, r.available_write());
      if (n === 0) break;
      // Records beyond the queue's room wait in the ring, so processing stops after the latest queued frame: a
      // waiting record written in frame order still lands on its sample.
      if (this.drain()) n = Math.max(1, Math.min(n, engine.lastFrame - engine.position + 1));
      for (let c = 0; c < this.input.length; c++) this.input[c]!.pop(engine.inputs[c]!, n);
      engine.process(n);
      for (let c = 0; c < this.output.length; c++) this.output[c]!.push(engine.outputs[c]!, n);
      budget -= n;
    }
    this.drain();
    this.status[0] = engine.position;
    this.status[2]! += Date.now() - started; // whole ticks: see Control.busy
    return this.status[CLOSED] === 0;
  }

  /** Moves control records into the engine queue as far as it has room; true if some remain in the ring. */
  private drain(): boolean {
    const { engine, records } = this;
    for (let n; (n = Math.min(this.control.available_read(), engine.free * RECORD)) >= RECORD; ) {
      const got = this.control.pop(records, Math.min(n - (n % RECORD), records.length));
      for (let i = 0; i < got; i += RECORD) engine.schedule(records[i]!, records[i + 1]!, records[i + 2]!);
    }
    return this.control.available_read() >= RECORD;
  }
}

class GraphInputProcessor extends AudioWorkletProcessor {
  private readonly rings: RingBuffer[];
  private readonly status: Float64Array;
  private silence = new Float32Array(128);

  constructor({ processorOptions: o }: { processorOptions: GraphInputOptions }) {
    super();
    this.rings = o.rings.map(f32);
    this.status = new Float64Array(o.status);
  }

  process(inputs: Float32Array[][]): boolean {
    const channels = inputs[0] ?? [];
    const n = channels[0]?.length ?? this.silence.length;
    let room = Infinity;
    for (const r of this.rings) room = Math.min(room, r.available_write());
    if (room < n) {
      this.status[1]! += n; // the whole quantum, so channels stay aligned
      return this.status[CLOSED] === 0;
    }
    if (this.silence.length < n) this.silence = new Float32Array(n);
    this.rings.forEach((r, c) => r.push(channels[c] ?? this.silence, n));
    this.status[0]! += n;
    return this.status[CLOSED] === 0;
  }
}

class GraphOutputProcessor extends AudioWorkletProcessor {
  private readonly rings: RingBuffer[];
  private readonly prefill: number;
  private readonly status: Float64Array;
  private playing = false;

  constructor({ processorOptions: o }: { processorOptions: GraphOutputOptions }) {
    super();
    this.rings = o.rings.map(f32);
    this.prefill = o.prefill;
    this.status = new Float64Array(o.status);
  }

  process(_: Float32Array[][], outputs: Float32Array[][]): boolean {
    const channels = outputs[0]!;
    const n = channels[0]!.length;
    let queued = Infinity;
    for (const r of this.rings) queued = Math.min(queued, r.available_read());
    if (!this.playing && queued >= this.prefill) this.playing = true;
    if (!this.playing) return this.status[CLOSED] === 0;
    const got = Math.min(queued, n);
    // outputChannelCount equals the ring count, so every ring has its output channel.
    this.rings.forEach((r, c) => {
      const out = channels[c]!;
      r.pop(out, got);
      out.fill(0, got);
    });
    this.status[0]! += got;
    if (got < n) {
      this.status[1]! += n - got;
      this.playing = false; // rebuffer to the prefill level instead of crackling frame by frame
    }
    return this.status[CLOSED] === 0;
  }
}

registerProcessor(DSP, DspProcessor as never);
registerProcessor(GRAPH_INPUT, GraphInputProcessor as never);
registerProcessor(GRAPH_OUTPUT, GraphOutputProcessor as never);
