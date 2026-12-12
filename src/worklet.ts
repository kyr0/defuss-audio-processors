/** AudioWorklet module. The DSP processor is data-driven: it consumes whatever its input rings hold, as far as its
 * output rings have room, and never invents or drops a sample. Only the two graph bridges follow the audio clock: the
 * input bridge drops a quantum its rings cannot take, the output bridge plays silence for frames its rings lack.
 * VERIFIED: make e2e finds live output equal to offline output in Chromium 151, including under a 2,501-record ramp. */
import { RingBuffer } from 'ringbuf.js';
import { Engine } from './engine.ts';
import { MOD_STEP } from './modulation.ts';
import { PreparedRack, RackSlot } from './rack.ts';
import {
  DSP, GRAPH_INPUT, GRAPH_OUTPUT, RACK, RACK_COURIER, RACK_PLAYING, type DspOptions, type GraphInputOptions, type GraphOutputOptions, type ModulateMessage,
  type RackCourierOptions, type RackMessage, type RackProcessorOptions, type RackReply, type SampleMessage, type SampleReply,
} from './protocol.ts';
import { CLOSED, FIRST_FRAME, RECORD } from './rings.ts';

declare const sampleRate: number;
declare class AudioWorkletProcessor {
  constructor(options?: unknown);
  readonly port: MessagePort;
}
/** The context frame of the quantum being processed (AudioWorkletGlobalScope). */
declare const currentFrame: number;
declare function registerProcessor(name: string, processor: new (options: { processorOptions: never }) => AudioWorkletProcessor): void;

const f32 = (sab: SharedArrayBuffer) => new RingBuffer(sab, Float32Array);
const MAX_FRAMES = 8192;
/** Frames a generator (a module without input rings) makes per callback: one render quantum, so it follows the audio
 * clock instead of filling its output rings ahead of the graph. */
const QUANTUM = 128;
/** A modulation ring holding more than this behind the audio drops the excess: modulation follows the newest value. */
const MOD_BACKLOG = 256;

/** A modulated parameter's ring and the latest value read from it; the engine holds the base and the range. */
interface Mod {
  ring: RingBuffer;
  value: number;
}

class DspProcessor extends AudioWorkletProcessor {
  private readonly engine: Engine;
  private readonly input: RingBuffer[];
  private readonly output: RingBuffer[];
  private readonly control: RingBuffer;
  private readonly status: Float64Array;
  private readonly records = new Float64Array(64 * RECORD);
  private readonly mods = new Map<number, Mod>();
  private readonly scratch = new Float32Array(1024);

  constructor({ processorOptions: o }: { processorOptions: DspOptions }) {
    super();
    this.engine = new Engine(o.module, sampleRate, o.channels, o.capacity);
    if (o.sample) this.engine.loadSample(o.sample);
    for (const [id, value] of o.params) this.engine.set(id, value);
    this.input = o.input.map(f32);
    this.output = o.output.map(f32);
    this.control = new RingBuffer(o.control, Float64Array);
    this.status = new Float64Array(o.status);
    // Port messages run on the audio thread between two process() calls, so a new recording or modulation lands
    // between quanta.
    this.port.onmessage = ({ data }: MessageEvent<SampleMessage | ModulateMessage>) => {
      if ('modulate' in data) this.modulate(data.modulate);
      else this.port.postMessage(this.load(data.sample));
    };
  }

  /** Starts, changes or ends the modulation of a parameter (Live.modulate). */
  private modulate({ id, ring, base, range, options }: ModulateMessage['modulate']): void {
    this.engine.modulate(id, ring ? range : null, base, options);
    if (ring) this.mods.set(id, { ring: f32(ring), value: 0 });
    else this.mods.delete(id);
  }

  /** Reads each modulation ring for the next `n` frames and moves its parameter: the newest value it holds, keeping
   * pace with the audio, or the last one while it is empty (a cable plugged late or a source that stalled). */
  private applyMods(n: number): void {
    for (const [id, mod] of this.mods) {
      const held = mod.ring.available_read();
      if (held > 0) {
        let take = held > n + MOD_BACKLOG ? held : Math.min(held, n);
        while (take > 0) {
          const got = mod.ring.pop(this.scratch, Math.min(take, this.scratch.length));
          if (got === 0) break;
          mod.value = this.scratch[got - 1]!;
          take -= got;
        }
      }
      this.engine.modulation(id, mod.value);
    }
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
      let n = Math.min(engine.block, budget, this.mods.size ? MOD_STEP : Infinity);
      for (const r of this.input) n = Math.min(n, r.available_read());
      for (const r of this.output) n = Math.min(n, r.available_write());
      if (n === 0) break;
      // Records beyond the queue's room wait in the ring, so processing stops after the latest queued frame: a
      // waiting record written in frame order still lands on its sample.
      if (this.drain()) n = Math.max(1, Math.min(n, engine.lastFrame - engine.position + 1));
      for (let c = 0; c < this.input.length; c++) this.input[c]!.pop(engine.inputs[c]!, n);
      if (this.mods.size) this.applyMods(n);
      engine.process(n);
      for (let c = 0; c < this.output.length; c++) this.output[c]!.push(engine.outputs[c]!, n);
      budget -= n;
    }
    this.drain();
    // the quantum of frame 0: a module without inputs computes frame k at context frame first + k (Live.first)
    if (this.status[FIRST_FRAME] === 0 && engine.position > 0) this.status[FIRST_FRAME] = currentFrame + 1;
    this.status[0] = engine.position;
    this.status[2]! += Date.now() - started; // whole ticks: see Control.busy
    return this.status[CLOSED] === 0;
  }

  /** Moves control records into the engine queue as far as it has room; true if some remain in the ring. */
  private drain(): boolean {
    const { engine, records } = this;
    for (let n; (n = Math.min(this.control.available_read(), engine.free * RECORD)) >= RECORD; ) {
      const got = this.control.pop(records, Math.min(n - (n % RECORD), records.length));
      // A record for a modulated parameter waits for its frame like any other: the engine moves the base there.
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
    if (this.status[FIRST_FRAME] === 0) this.status[FIRST_FRAME] = currentFrame + 1;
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

/** A whole rack (src/rack.ts) on the audio thread: the node's input in, its output out, one render quantum per call,
 * the same PreparedRack that renderRack drives offline, so the two give the same samples. */
/** The rack processors of this global scope by key, and replacements that reached it before their rack. */
const racks = new Map<number, RackProcessor>(), early = new Map<number, RackCourierOptions[]>();

class RackProcessor extends AudioWorkletProcessor {
  private readonly key: number;
  private readonly slot: RackSlot;
  private readonly status: Float64Array;
  /** Meter and telemetry memory by revision; the playing revision's is written, older ones are dropped once it plays. */
  private readonly meters = new Map<number, { peaks: Float32Array; telemetry: Float32Array }>();

  constructor({ processorOptions: o }: { processorOptions: RackProcessorOptions }) {
    super();
    const rack = PreparedRack.fromPlan(o.plan);
    if (!rack.enqueue(o.events)) throw new RangeError('rack: too many events for one node queue');
    this.key = o.key;
    this.slot = new RackSlot(rack);
    this.status = new Float64Array(o.status);
    this.meters.set(0, { peaks: new Float32Array(o.meters), telemetry: new Float32Array(o.telemetry) });
    this.port.onmessage = ({ data }: MessageEvent<RackMessage>) => {
      let reply: RackReply;
      try {
        reply = { id: data.id, ok: this.slot.enqueue(data.events) };
      } catch (e) {
        reply = { id: data.id, ok: false, error: e instanceof Error ? e.message : String(e) };
      }
      this.port.postMessage(reply);
    };
    racks.set(o.key, this);
    for (const c of early.get(o.key) ?? []) this.replace(c);
    early.delete(o.key);
  }

  /** A replacement a courier brought (RackSlot.replace); the reply goes out on this rack's port. */
  replace(c: RackCourierOptions): void {
    try {
      this.slot.replace(c.plan, c.options, (result) => {
        if (result.ok) this.meters.set(result.revision, { peaks: new Float32Array(c.meters), telemetry: new Float32Array(c.telemetry) });
        this.port.postMessage({ id: c.id, ...result } satisfies RackReply);
      });
    } catch (e) {
      this.port.postMessage({ id: c.id, ok: false, error: e instanceof Error ? e.message : String(e) } satisfies RackReply);
    }
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0]!, n = out[0]!.length, slot = this.slot;
    slot.processInto(inputs[0] ?? [], out, n);
    if (slot.playing !== this.status[RACK_PLAYING]) for (const k of this.meters.keys()) if (k < slot.playing) this.meters.delete(k);
    const memory = this.meters.get(slot.playing)!;
    slot.drainPeaks(memory.peaks);
    slot.drainTelemetry(memory.telemetry);
    this.status[0]! += n;
    this.status[RACK_PLAYING] = slot.playing;
    if (this.status[CLOSED] === 0) return true;
    racks.delete(this.key);
    return false;
  }
}

/** Carries a replacement to its rack in its processorOptions (RackCourierOptions), then ends. */
class RackCourier extends AudioWorkletProcessor {
  constructor({ processorOptions: c }: { processorOptions: RackCourierOptions }) {
    super();
    const rack = racks.get(c.rack);
    if (rack) rack.replace(c);
    else early.set(c.rack, [...(early.get(c.rack) ?? []), c]);
  }

  process(): boolean {
    return false;
  }
}

registerProcessor(DSP, DspProcessor as never);
registerProcessor(RACK, RackProcessor as never);
registerProcessor(RACK_COURIER, RackCourier as never);
registerProcessor(GRAPH_INPUT, GraphInputProcessor as never);
registerProcessor(GRAPH_OUTPUT, GraphOutputProcessor as never);
