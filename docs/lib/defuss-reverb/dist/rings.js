import { RingBuffer } from "ringbuf.js";
import { Kernel } from "./kernel.js";
const SIGNAL = 0, RUN = 1, KEY = 2, UNDERRUNS = 3, OVERFLOWS = 4, STARTED = 5, READY = 6;
const IN = 3, OUT = 6, BLOCK = 256;
const clampBuffer = (frames) => Math.min(16384, Math.max(128, Math.ceil(frames / 128) * 128));
function sharedRings(bufferFrames) {
  const frames = clampBuffer(bufferFrames), state = new SharedArrayBuffer(8 * 4);
  new Int32Array(state)[RUN] = 1;
  return {
    bufferFrames: frames,
    input: RingBuffer.getStorageForCapacity((frames + 2048) * IN, Float32Array),
    output: RingBuffer.getStorageForCapacity((2 * frames + 2048) * OUT, Float32Array),
    control: RingBuffer.getStorageForCapacity(4096 * 3, Float64Array),
    state,
    start: new SharedArrayBuffer(8)
  };
}
class ControlWriter {
  ring;
  record = new Float64Array(3);
  constructor(shared) {
    this.ring = new RingBuffer(shared.control, Float64Array);
  }
  push(frame, id, value) {
    this.record[0] = frame;
    this.record[1] = id;
    this.record[2] = value;
    return this.ring.available_write() >= 3 && this.ring.push(this.record) === 3;
  }
}
class RingIO {
  constructor(shared) {
    this.shared = shared;
    this.input = new RingBuffer(shared.input, Float32Array);
    this.output = new RingBuffer(shared.output, Float32Array);
    this.state = new Int32Array(shared.state);
    this.start = new Float64Array(shared.start);
  }
  state;
  input;
  output;
  start;
  inScratch = new Float32Array(128 * IN);
  outScratch = new Float32Array(128 * OUT);
  get running() {
    return Atomics.load(this.state, RUN) === 1;
  }
  /** One render quantum: play what the worker rendered (silence when it is late), then queue the input and wake it.
   * Playing first means the worker cannot have rendered this quantum yet, so the ring holds exactly the buffer in
   * steady state and anything beyond it is a backlog from earlier underruns. */
  exchange(main, key, outs, n, frame) {
    if (n * OUT > this.outScratch.length) {
      this.inScratch = new Float32Array(n * IN);
      this.outScratch = new Float32Array(n * OUT);
    }
    if (!Atomics.load(this.state, READY)) {
      for (const bus of outs) for (const plane of bus) plane.fill(0, 0, n);
      return;
    }
    if (!Atomics.load(this.state, STARTED)) {
      this.start[0] = frame;
      Atomics.store(this.state, STARTED, 1);
    }
    let excess = this.output.available_read() - this.shared.bufferFrames * OUT;
    while (excess > 0) excess -= this.output.pop(this.outScratch, Math.min(excess, this.outScratch.length));
    const y = this.outScratch, ready = this.output.available_read() >= n * OUT;
    if (ready) this.output.pop(y, n * OUT);
    else Atomics.add(this.state, UNDERRUNS, 1);
    for (let bus = 0; bus < 3; ++bus)
      for (let c = 0; c < 2; ++c) {
        const plane = outs[bus]?.[c];
        if (!plane) continue;
        if (!ready) plane.fill(0, 0, n);
        else for (let i = 0; i < n; ++i) plane[i] = y[OUT * i + 2 * bus + c];
      }
    const x = this.inScratch;
    for (let i = 0; i < n; ++i) {
      const a = main?.[0]?.[i] ?? 0, b = main?.[1]?.[i] ?? a;
      x[IN * i] = a;
      x[IN * i + 1] = b;
      x[IN * i + 2] = key?.[i] ?? 0;
    }
    if (this.input.available_write() >= n * IN) this.input.push(x, n * IN);
    else Atomics.add(this.state, OVERFLOWS, 1);
    Atomics.store(this.state, KEY, key ? 1 : 0);
    Atomics.add(this.state, SIGNAL, 1);
    Atomics.notify(this.state, SIGNAL);
  }
}
class RingRenderer {
  kernel;
  state;
  input;
  output;
  control;
  start;
  frame = NaN;
  inScratch = new Float32Array(BLOCK * IN);
  outScratch = new Float32Array(BLOCK * OUT);
  record = new Float64Array(3);
  frames = new Float64Array(4096);
  ids = new Int16Array(4096);
  values = new Float32Array(4096);
  used = 0;
  constructor(module, sampleRate, params, events, shared) {
    this.kernel = new Kernel(module, sampleRate, 3, params);
    this.input = new RingBuffer(shared.input, Float32Array);
    this.output = new RingBuffer(shared.output, Float32Array);
    this.control = new RingBuffer(shared.control, Float64Array);
    this.state = new Int32Array(shared.state);
    this.start = new Float64Array(shared.start);
    for (const e of events) this.queue(e.frame, e.id, e.value);
    const silence = new Float32Array(shared.bufferFrames * OUT);
    this.output.push(silence);
    Atomics.store(this.state, READY, 1);
  }
  queue(frame, id, value) {
    if (this.used === this.frames.length) throw new Error("Automation queue full");
    let i = this.used++;
    while (i > 0 && this.frames[i - 1] > frame) {
      this.frames[i] = this.frames[i - 1];
      this.ids[i] = this.ids[i - 1];
      this.values[i] = this.values[i - 1];
      --i;
    }
    this.frames[i] = frame;
    this.ids[i] = id;
    this.values[i] = value;
  }
  /** Render all queued input; returns the frames rendered. */
  pump() {
    if (!Atomics.load(this.state, STARTED)) return 0;
    if (Number.isNaN(this.frame)) this.frame = this.start[0];
    while (this.control.available_read() >= 3) {
      this.control.pop(this.record, 3);
      this.queue(this.record[0] < 0 ? -Infinity : this.record[0], this.record[1], this.record[2]);
    }
    const k = this.kernel, dsp = k.dsp;
    let done = 0;
    for (; ; ) {
      const n = Math.min(
        BLOCK,
        Math.floor(this.input.available_read() / IN),
        Math.floor(this.output.available_write() / OUT)
      );
      if (n <= 0) return done;
      const x = this.inScratch, y = this.outScratch;
      this.input.pop(x, n * IN);
      for (let i = 0; i < n; ++i) {
        k.input[0][i] = x[IN * i];
        k.input[1][i] = x[IN * i + 1];
        k.input[2][i] = x[IN * i + 2];
      }
      dsp.dap_sidechain(Atomics.load(this.state, KEY));
      let pos = 0, used = 0;
      while (pos < n) {
        while (used < this.used && this.frames[used] <= this.frame + pos) {
          const id = this.ids[used], value = this.values[used++];
          if (id < 0) dsp.dap_reset();
          else dsp.dap_set(id, value);
        }
        const next = used < this.used ? this.frames[used] - this.frame : n;
        const end = Math.min(n, Math.max(pos + 1, next));
        dsp.dap_process(pos, end - pos);
        pos = end;
      }
      if (used) {
        this.frames.copyWithin(0, used, this.used);
        this.ids.copyWithin(0, used, this.used);
        this.values.copyWithin(0, used, this.used);
        this.used -= used;
      }
      for (let i = 0; i < n; ++i) {
        y[OUT * i] = k.output[0][i];
        y[OUT * i + 1] = k.output[1][i];
        y[OUT * i + 2] = k.wet[0][i];
        y[OUT * i + 3] = k.wet[1][i];
        y[OUT * i + 4] = x[IN * i];
        y[OUT * i + 5] = x[IN * i + 1];
      }
      this.output.push(y, n * OUT);
      this.frame += n;
      done += n;
    }
  }
}
export {
  ControlWriter,
  KEY,
  OVERFLOWS,
  READY,
  RUN,
  RingIO,
  RingRenderer,
  SIGNAL,
  STARTED,
  UNDERRUNS,
  clampBuffer,
  sharedRings
};
