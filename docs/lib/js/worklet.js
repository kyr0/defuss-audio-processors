import { R as RECORD, d as RingBuffer, F as FIRST_FRAME, b as CLOSED } from './rings-DeOlI-Em.js';
import { E as Engine, M as MOD_STEP } from './offline-CW7qLl7o.js';
import { P as PreparedRack, f as RackSlot } from './rack-DcZp0YL6.js';
import { c as RACK_PLAYING, D as DSP, R as RACK, b as RACK_COURIER, G as GRAPH_INPUT, a as GRAPH_OUTPUT } from './protocol-BsO-_d7a.js';
import './spec-Bbndk8nJ.js';
import './curve-Dg1i1S5q.js';
import './voice-BN2GhCh6.js';

const f32 = (sab) => new RingBuffer(sab, Float32Array);
const MAX_FRAMES = 8192;
const QUANTUM = 128;
const MOD_BACKLOG = 256;
class DspProcessor extends AudioWorkletProcessor {
  engine;
  input;
  output;
  control;
  status;
  records = new Float64Array(64 * RECORD);
  mods = /* @__PURE__ */ new Map();
  scratch = new Float32Array(1024);
  constructor({ processorOptions: o }) {
    super();
    this.engine = new Engine(o.module, sampleRate, o.channels, o.capacity);
    if (o.sample) this.engine.loadSample(o.sample);
    for (const [id, value] of o.params) this.engine.set(id, value);
    this.input = o.input.map(f32);
    this.output = o.output.map(f32);
    this.control = new RingBuffer(o.control, Float64Array);
    this.status = new Float64Array(o.status);
    this.port.onmessage = ({ data }) => {
      if ("modulate" in data) this.modulate(data.modulate);
      else this.port.postMessage(this.load(data.sample));
    };
  }
  /** Starts, changes or ends the modulation of a parameter (Live.modulate). */
  modulate({ id, ring, base, range, options }) {
    this.engine.modulate(id, ring ? range : null, base, options);
    if (ring) this.mods.set(id, { ring: f32(ring), value: 0 });
    else this.mods.delete(id);
  }
  /** Reads each modulation ring for the next `n` frames and moves its parameter: the newest value it holds, keeping
   * pace with the audio, or the last one while it is empty (a cable plugged late or a source that stalled). */
  applyMods(n) {
    for (const [id, mod] of this.mods) {
      const held = mod.ring.available_read();
      if (held > 0) {
        let take = held > n + MOD_BACKLOG ? held : Math.min(held, n);
        while (take > 0) {
          const got = mod.ring.pop(this.scratch, Math.min(take, this.scratch.length));
          if (got === 0) break;
          mod.value = this.scratch[got - 1];
          take -= got;
        }
      }
      this.engine.modulation(id, mod.value);
    }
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
      let n = Math.min(engine.block, budget, this.mods.size ? MOD_STEP : Infinity);
      for (const r of this.input) n = Math.min(n, r.available_read());
      for (const r of this.output) n = Math.min(n, r.available_write());
      if (n === 0) break;
      if (this.drain()) n = Math.max(1, Math.min(n, engine.lastFrame - engine.position + 1));
      for (let c = 0; c < this.input.length; c++) this.input[c].pop(engine.inputs[c], n);
      if (this.mods.size) this.applyMods(n);
      engine.process(n);
      for (let c = 0; c < this.output.length; c++) this.output[c].push(engine.outputs[c], n);
      budget -= n;
    }
    this.drain();
    if (this.status[FIRST_FRAME] === 0 && engine.position > 0) this.status[FIRST_FRAME] = currentFrame + 1;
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
    if (this.status[FIRST_FRAME] === 0) this.status[FIRST_FRAME] = currentFrame + 1;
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
const racks = /* @__PURE__ */ new Map(), early = /* @__PURE__ */ new Map();
class RackProcessor extends AudioWorkletProcessor {
  key;
  slot;
  status;
  /** Meter and telemetry memory by revision; the playing revision's is written, older ones are dropped once it plays. */
  meters = /* @__PURE__ */ new Map();
  constructor({ processorOptions: o }) {
    super();
    const rack = PreparedRack.fromPlan(o.plan);
    if (!rack.enqueue(o.events)) throw new RangeError("rack: too many events for one node queue");
    this.key = o.key;
    this.slot = new RackSlot(rack);
    this.status = new Float64Array(o.status);
    this.meters.set(0, { peaks: new Float32Array(o.meters), telemetry: new Float32Array(o.telemetry) });
    this.port.onmessage = ({ data }) => {
      let reply;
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
  replace(c) {
    try {
      this.slot.replace(c.plan, c.options, (result) => {
        if (result.ok) this.meters.set(result.revision, { peaks: new Float32Array(c.meters), telemetry: new Float32Array(c.telemetry) });
        this.port.postMessage({ id: c.id, ...result });
      });
    } catch (e) {
      this.port.postMessage({ id: c.id, ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  }
  process(inputs, outputs) {
    const out = outputs[0], n = out[0].length, slot = this.slot;
    slot.processInto(inputs[0] ?? [], out, n);
    if (slot.playing !== this.status[RACK_PLAYING]) {
      for (const k of this.meters.keys()) if (k < slot.playing) this.meters.delete(k);
    }
    const memory = this.meters.get(slot.playing);
    slot.drainPeaks(memory.peaks);
    slot.drainTelemetry(memory.telemetry);
    this.status[0] += n;
    this.status[RACK_PLAYING] = slot.playing;
    if (this.status[CLOSED] === 0) return true;
    racks.delete(this.key);
    return false;
  }
}
class RackCourier extends AudioWorkletProcessor {
  constructor({ processorOptions: c }) {
    super();
    const rack = racks.get(c.rack);
    if (rack) rack.replace(c);
    else early.set(c.rack, [...early.get(c.rack) ?? [], c]);
  }
  process() {
    return false;
  }
}
registerProcessor(DSP, DspProcessor);
registerProcessor(RACK, RackProcessor);
registerProcessor(RACK_COURIER, RackCourier);
registerProcessor(GRAPH_INPUT, GraphInputProcessor);
registerProcessor(GRAPH_OUTPUT, GraphOutputProcessor);
