import { R as RECORD, a as RingBuffer, C as CLOSED, D as DSP, G as GRAPH_INPUT, b as GRAPH_OUTPUT } from './rings-e2b4-8gI.js';
import { E as Engine } from './spec-Bbv9TSF_.js';

const f32 = (sab) => new RingBuffer(sab, Float32Array);
const MAX_FRAMES = 8192;
const QUANTUM = 128;
class DspProcessor extends AudioWorkletProcessor {
  engine;
  input;
  output;
  control;
  status;
  records = new Float64Array(64 * RECORD);
  constructor({ processorOptions: o }) {
    super();
    this.engine = new Engine(o.module, sampleRate, o.channels, o.capacity);
    if (o.sample) this.engine.loadSample(o.sample);
    for (const [id, value] of o.params) this.engine.set(id, value);
    this.input = o.input.map(f32);
    this.output = o.output.map(f32);
    this.control = new RingBuffer(o.control, Float64Array);
    this.status = new Float64Array(o.status);
    this.port.onmessage = ({ data }) => this.port.postMessage(this.load(data.sample));
  }
  /** Engine.loadSample with its outcome as the reply Live.loadSample waits for. */
  load(sample) {
    try {
      this.engine.loadSample(sample);
      return { frame: this.engine.position };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  }
  process() {
    const { engine } = this, started = Date.now();
    for (let budget = this.input.length ? MAX_FRAMES : QUANTUM; budget > 0; ) {
      let n = Math.min(engine.block, budget);
      for (const r of this.input) n = Math.min(n, r.available_read());
      for (const r of this.output) n = Math.min(n, r.available_write());
      if (n === 0) break;
      if (this.drain()) n = Math.max(1, Math.min(n, engine.lastFrame - engine.position + 1));
      for (let c = 0; c < this.input.length; c++) this.input[c].pop(engine.inputs[c], n);
      engine.process(n);
      for (let c = 0; c < this.output.length; c++) this.output[c].push(engine.outputs[c], n);
      budget -= n;
    }
    this.drain();
    this.status[0] = engine.position;
    this.status[2] += Date.now() - started;
    return this.status[CLOSED] === 0;
  }
  /** Moves control records into the engine queue as far as it has room; true if some remain in the ring. */
  drain() {
    const { engine, records } = this;
    for (let n; (n = Math.min(this.control.available_read(), engine.free * RECORD)) >= RECORD; ) {
      const got = this.control.pop(records, Math.min(n - n % RECORD, records.length));
      for (let i = 0; i < got; i += RECORD) engine.schedule(records[i], records[i + 1], records[i + 2]);
    }
    return this.control.available_read() >= RECORD;
  }
}
class GraphInputProcessor extends AudioWorkletProcessor {
  rings;
  status;
  silence = new Float32Array(128);
  constructor({ processorOptions: o }) {
    super();
    this.rings = o.rings.map(f32);
    this.status = new Float64Array(o.status);
  }
  process(inputs) {
    const channels = inputs[0] ?? [];
    const n = channels[0]?.length ?? this.silence.length;
    let room = Infinity;
    for (const r of this.rings) room = Math.min(room, r.available_write());
    if (room < n) {
      this.status[1] += n;
      return this.status[CLOSED] === 0;
    }
    if (this.silence.length < n) this.silence = new Float32Array(n);
    this.rings.forEach((r, c) => r.push(channels[c] ?? this.silence, n));
    this.status[0] += n;
    return this.status[CLOSED] === 0;
  }
}
class GraphOutputProcessor extends AudioWorkletProcessor {
  rings;
  prefill;
  status;
  playing = false;
  constructor({ processorOptions: o }) {
    super();
    this.rings = o.rings.map(f32);
    this.prefill = o.prefill;
    this.status = new Float64Array(o.status);
  }
  process(_, outputs) {
    const channels = outputs[0];
    const n = channels[0].length;
    let queued = Infinity;
    for (const r of this.rings) queued = Math.min(queued, r.available_read());
    if (!this.playing && queued >= this.prefill) this.playing = true;
    if (!this.playing) return this.status[CLOSED] === 0;
    const got = Math.min(queued, n);
    this.rings.forEach((r, c) => {
      const out = channels[c];
      r.pop(out, got);
      out.fill(0, got);
    });
    this.status[0] += got;
    if (got < n) {
      this.status[1] += n - got;
      this.playing = false;
    }
    return this.status[CLOSED] === 0;
  }
}
registerProcessor(DSP, DspProcessor);
registerProcessor(GRAPH_INPUT, GraphInputProcessor);
registerProcessor(GRAPH_OUTPUT, GraphOutputProcessor);
