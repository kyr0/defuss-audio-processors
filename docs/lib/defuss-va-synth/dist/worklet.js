// node_modules/ringbuf.js/dist/index.mjs
var RingBuffer = class {
  /** Allocate the SharedArrayBuffer for a RingBuffer, based on the type and
   * capacity required
   * @param capacity The number of elements the ring buffer will be
   * able to hold.
   * @param type A typed array constructor, the type that this ring
   * buffer will hold.
   * @return A SharedArrayBuffer of the right size.
   */
  static getStorageForCapacity(capacity, type) {
    if (!type.BYTES_PER_ELEMENT) {
      throw TypeError("Pass in an ArrayBuffer subclass");
    }
    const bytes = 8 + (capacity + 1) * type.BYTES_PER_ELEMENT;
    return new SharedArrayBuffer(bytes);
  }
  /**
   * @param sab A SharedArrayBuffer obtained by calling
   * {@link RingBuffer.getStorageForCapacity}.
   * @param type A typed array constructor, the type that this ring
   * buffer will hold.
   */
  constructor(sab, type) {
    if (type.BYTES_PER_ELEMENT === void 0) {
      throw TypeError("Pass a concrete typed array class as second argument");
    }
    this._type = type;
    this._capacity = (sab.byteLength - 8) / type.BYTES_PER_ELEMENT;
    this.buf = sab;
    this.write_ptr = new Uint32Array(this.buf, 0, 1);
    this.read_ptr = new Uint32Array(this.buf, 4, 1);
    this.storage = new type(this.buf, 8, this._capacity);
  }
  /**
   * @return the type of the underlying ArrayBuffer for this RingBuffer. This
   * allows implementing crude type checking.
   */
  type() {
    return this._type.name;
  }
  /**
   * Push elements to the ring buffer.
   * @param elements A typed array of the same type as passed in the ctor, to be written to the queue.
   * @param length If passed, the maximum number of elements to push.
   * If not passed, all elements in the input array are pushed.
   * @param offset If passed, a starting index in elements from which
   * the elements are read. If not passed, elements are read from index 0.
   * @return the number of elements written to the queue.
   */
  push(elements, length, offset = 0) {
    const rd = Atomics.load(this.read_ptr, 0);
    const wr = Atomics.load(this.write_ptr, 0);
    if ((wr + 1) % this._storage_capacity() === rd) {
      return 0;
    }
    const len = length !== void 0 ? length : elements.length;
    const to_write = Math.min(this._available_write(rd, wr), len);
    const first_part = Math.min(this._storage_capacity() - wr, to_write);
    const second_part = to_write - first_part;
    this._copy(elements, offset, this.storage, wr, first_part);
    this._copy(elements, offset + first_part, this.storage, 0, second_part);
    Atomics.store(
      this.write_ptr,
      0,
      (wr + to_write) % this._storage_capacity()
    );
    return to_write;
  }
  /**
   * Write bytes to the ring buffer using callbacks. This create wrapper
   * objects and can GC, so it's best to no use this variant from a real-time
   * thread such as an AudioWorklerProcessor `process` method.
   * The callback is passed two typed arrays of the same type, to be filled.
   * This allows skipping copies if the API that produces the data writes is
   * passed arrays to write to, such as `AudioData.copyTo`.
   * @param amount The maximum number of elements to write to the ring
   * buffer. If amount is more than the number of slots available for writing,
   * then the number of slots available for writing will be made available: no
   * overwriting of elements can happen.
   * @param cb A callback with two parameters, that are two typed
   * array of the correct type, in which the data need to be copied. If the
   * callback doesn't return anything, it is assumed all the elements
   * have been written to. Otherwise, it is assumed that the returned number is
   * the number of elements that have been written to, and those elements have
   * been written started at the beginning of the requested buffer space.
   *
   * @return The number of elements written to the queue.
   */
  writeCallback(amount, cb) {
    const rd = Atomics.load(this.read_ptr, 0);
    const wr = Atomics.load(this.write_ptr, 0);
    if ((wr + 1) % this._storage_capacity() === rd) {
      return 0;
    }
    const to_write = Math.min(this._available_write(rd, wr), amount);
    const first_part = Math.min(this._storage_capacity() - wr, to_write);
    const second_part = to_write - first_part;
    const first_part_buf = new this._type(
      this.storage.buffer,
      8 + wr * this.storage.BYTES_PER_ELEMENT,
      first_part
    );
    const second_part_buf = new this._type(
      this.storage.buffer,
      8 + 0,
      second_part
    );
    const written = cb(first_part_buf, second_part_buf) || to_write;
    Atomics.store(this.write_ptr, 0, (wr + written) % this._storage_capacity());
    return written;
  }
  /**
   * Write bytes to the ring buffer using a callback.
   *
   * This allows skipping copies if the API that produces the data writes is
   * passed arrays to write to, such as `AudioData.copyTo`.
   *
   * @param amount The maximum number of elements to write to the ring
   * buffer. If amount is more than the number of slots available for writing,
   * then the number of slots available for writing will be made available: no
   * overwriting of elements can happen.
   * @param cb A callback with five parameters:
   *
   * (1) The internal storage of the ring buffer as a typed array
   * (2) An offset to start writing from
   * (3) A number of elements to write at this offset
   * (4) Another offset to start writing from
   * (5) A number of elements to write at this second offset
   *
   * If the callback doesn't return anything, it is assumed all the elements
   * have been written to. Otherwise, it is assumed that the returned number is
   * the number of elements that have been written to, and those elements have
   * been written started at the beginning of the requested buffer space.
   * @return The number of elements written to the queue.
   */
  writeCallbackWithOffset(amount, cb) {
    const rd = Atomics.load(this.read_ptr, 0);
    const wr = Atomics.load(this.write_ptr, 0);
    if ((wr + 1) % this._storage_capacity() === rd) {
      return 0;
    }
    const to_write = Math.min(this._available_write(rd, wr), amount);
    const first_part = Math.min(this._storage_capacity() - wr, to_write);
    const second_part = to_write - first_part;
    const written = cb(this.storage, wr, first_part, 0, second_part) || to_write;
    Atomics.store(this.write_ptr, 0, (wr + written) % this._storage_capacity());
    return written;
  }
  /**
   * Read up to `elements.length` elements from the ring buffer. `elements` is a typed
   * array of the same type as passed in the ctor.
   * Returns the number of elements read from the queue, they are placed at the
   * beginning of the array passed as parameter.
   * @param elements An array in which the elements read from the
   * queue will be written, starting at the beginning of the array.
   * @param length If passed, the maximum number of elements to pop. If
   * not passed, up to elements.length are popped.
   * @param offset If passed, an index in elements in which the data is
   * written to. `elements.length - offset` must be greater or equal to
   * `length`.
   * @return The number of elements read from the queue.
   */
  pop(elements, length, offset = 0) {
    const rd = Atomics.load(this.read_ptr, 0);
    const wr = Atomics.load(this.write_ptr, 0);
    if (wr === rd) {
      return 0;
    }
    const len = length !== void 0 ? length : elements.length;
    const to_read = Math.min(this._available_read(rd, wr), len);
    const first_part = Math.min(this._storage_capacity() - rd, to_read);
    const second_part = to_read - first_part;
    this._copy(this.storage, rd, elements, offset, first_part);
    this._copy(this.storage, 0, elements, offset + first_part, second_part);
    Atomics.store(this.read_ptr, 0, (rd + to_read) % this._storage_capacity());
    return to_read;
  }
  /**
   * @return True if the ring buffer is empty false otherwise. This can be late
   * on the reader side: it can return true even if something has just been
   * pushed.
   */
  empty() {
    const rd = Atomics.load(this.read_ptr, 0);
    const wr = Atomics.load(this.write_ptr, 0);
    return wr === rd;
  }
  /**
   * @return True if the ring buffer is full, false otherwise. This can be late
   * on the write side: it can return true when something has just been popped.
   */
  full() {
    const rd = Atomics.load(this.read_ptr, 0);
    const wr = Atomics.load(this.write_ptr, 0);
    return (wr + 1) % this._storage_capacity() === rd;
  }
  /**
   * @return The usable capacity for the ring buffer: the number of elements
   * that can be stored.
   */
  capacity() {
    return this._capacity - 1;
  }
  /**
   * @return The number of elements available for reading. This can be late, and
   * report less elements that is actually in the queue, when something has just
   * been enqueued.
   */
  availableRead() {
    const rd = Atomics.load(this.read_ptr, 0);
    const wr = Atomics.load(this.write_ptr, 0);
    return this._available_read(rd, wr);
  }
  /**
   * Compatibility alias for availableRead().
   *
   * @return The number of elements available for reading. This can be late, and
   * report less elements that is actually in the queue, when something has just
   * been enqueued.
   *
   * @deprecated
   */
  available_read() {
    return this.availableRead();
  }
  /**
   * @return The number of elements available for writing. This can be late, and
   * report less elements that is actually available for writing, when something
   * has just been dequeued.
   */
  availableWrite() {
    const rd = Atomics.load(this.read_ptr, 0);
    const wr = Atomics.load(this.write_ptr, 0);
    return this._available_write(rd, wr);
  }
  /**
   * Compatibility alias for availableWrite.
   *
   * @return The number of elements available for writing. This can be late, and
   * report less elements that is actually available for writing, when something
   * has just been dequeued.
   *
   * @deprecated
   */
  available_write() {
    return this.availableWrite();
  }
  // private methods //
  /**
   * @return Number of elements available for reading, given a read and write
   * pointer.
   * @private
   */
  _available_read(rd, wr) {
    return (wr + this._storage_capacity() - rd) % this._storage_capacity();
  }
  /**
   * @return Number of elements available from writing, given a read and write
   * pointer.
   * @private
   */
  _available_write(rd, wr) {
    return this.capacity() - this._available_read(rd, wr);
  }
  /**
   * @return The size of the storage for elements not accounting the space for
   * the index, counting the empty slot.
   * @private
   */
  _storage_capacity() {
    return this._capacity;
  }
  /**
   * Copy `size` elements from `input`, starting at offset `offset_input`, to
   * `output`, starting at offset `offset_output`.
   * @param input The array to copy from
   * @param offset_input The index at which to start the copy
   * @param output The array to copy to
   * @param offset_output The index at which to start copying the elements to
   * @param size The number of elements to copy
   * @private
   */
  _copy(input, offset_input, output, offset_output, size) {
    if (!size) {
      return;
    }
    if (offset_input === 0 && offset_output + input.length <= this._storage_capacity() && input.length === size) {
      output.set(input, offset_output);
      return;
    }
    let i = 0;
    const unrollFactor = 16;
    for (; i <= size - unrollFactor; i += unrollFactor) {
      output[offset_output + i] = input[offset_input + i];
      output[offset_output + i + 1] = input[offset_input + i + 1];
      output[offset_output + i + 2] = input[offset_input + i + 2];
      output[offset_output + i + 3] = input[offset_input + i + 3];
      output[offset_output + i + 4] = input[offset_input + i + 4];
      output[offset_output + i + 5] = input[offset_input + i + 5];
      output[offset_output + i + 6] = input[offset_input + i + 6];
      output[offset_output + i + 7] = input[offset_input + i + 7];
      output[offset_output + i + 8] = input[offset_input + i + 8];
      output[offset_output + i + 9] = input[offset_input + i + 9];
      output[offset_output + i + 10] = input[offset_input + i + 10];
      output[offset_output + i + 11] = input[offset_input + i + 11];
      output[offset_output + i + 12] = input[offset_input + i + 12];
      output[offset_output + i + 13] = input[offset_input + i + 13];
      output[offset_output + i + 14] = input[offset_input + i + 14];
      output[offset_output + i + 15] = input[offset_input + i + 15];
    }
    for (; i < size; i++) {
      output[offset_output + i] = input[offset_input + i];
    }
  }
};

// src/transport/pipe.ts
var CHUNK = 128;
var CTRL = { active: 0, wake: 1, underruns: 2, missingFrames: 3, queue: 4, late: 5, rejected: 6, playSeq: 7, playLo: 8, playHi: 9, offsetLo: 14, offsetHi: 15, lowWater: 16 };
var BINS = 256;
var HEADER_BYTES = 68;
function timeBin(us) {
  if (us <= 2048) return Math.max(0, Math.ceil(us / 16) - 1);
  if (us <= 10240) return 127 + Math.ceil((us - 2048) / 128);
  return Math.min(BINS - 1, 191 + Math.ceil((us - 10240) / 1024));
}
function upperMicros(bin) {
  if (bin < 128) return (bin + 1) * 16;
  if (bin < 192) return 2048 + (bin - 127) * 128;
  return 10240 + (bin - 191) * 1024;
}
var AudioPipe = class {
  control;
  produced;
  ring;
  hist;
  maxMicros;
  lowWater = Infinity;
  lastPlayback = 0;
  lastContextOffset;
  scratch = new Float32Array(CHUNK * 2);
  constructor(storage) {
    this.ring = new RingBuffer(storage.audio, Float32Array);
    this.control = new Int32Array(storage.control, 0, 17);
    this.produced = new BigInt64Array(storage.control, 48, 1);
    this.maxMicros = new Int32Array(storage.control, 40, 2);
    this.hist = new Int32Array(storage.control, HEADER_BYTES, 2 * BINS);
  }
  get availableFrames() {
    return this.ring.availableRead() / 2;
  }
  get writableFrames() {
    return this.ring.availableWrite() / 2;
  }
  write(left, right, count) {
    if (!Number.isSafeInteger(count) || count < 0 || count > left.length || count > right.length || count > this.writableFrames) throw new RangeError("Invalid audio ring write");
    let offset = 0;
    while (offset < count) {
      const n = Math.min(count - offset, CHUNK);
      for (let i = 0; i < n; i++) {
        this.scratch[2 * i] = left[offset + i];
        this.scratch[2 * i + 1] = right[offset + i];
      }
      if (this.ring.push(this.scratch, n * 2) !== n * 2) throw new Error("Concurrent audio producer");
      offset += n;
    }
  }
  /** Audio thread: no waits, temporary views, allocations or fixed-quantum assumption. */
  read(left, right) {
    const queued = this.availableFrames;
    const available = Math.min(queued, left.length, right.length);
    const remaining = queued - available;
    if (remaining < this.lowWater) {
      this.lowWater = remaining;
      Atomics.store(this.control, CTRL.lowWater, remaining);
    }
    let offset = 0;
    while (offset < available) {
      const n = Math.min(available - offset, CHUNK);
      this.ring.pop(this.scratch, 2 * n);
      for (let i = 0; i < n; i++) {
        left[offset + i] = this.scratch[2 * i];
        right[offset + i] = this.scratch[2 * i + 1];
      }
      offset += n;
    }
    if (offset < left.length) left.fill(0, offset);
    if (offset < right.length) right.fill(0, offset);
    return offset;
  }
  publishPlayback(frames, contextOffset) {
    Atomics.add(this.control, CTRL.playSeq, 1);
    Atomics.store(this.control, CTRL.playLo, frames >>> 0);
    Atomics.store(this.control, CTRL.playHi, Math.floor(frames / 4294967296));
    Atomics.store(this.control, CTRL.offsetLo, contextOffset >>> 0);
    Atomics.store(this.control, CTRL.offsetHi, Math.floor(contextOffset / 4294967296));
    Atomics.add(this.control, CTRL.playSeq, 1);
  }
  readPlayback() {
    for (let attempt = 0; attempt < 4; attempt++) {
      const sequence = Atomics.load(this.control, CTRL.playSeq);
      const hi = Atomics.load(this.control, CTRL.playHi), lo = Atomics.load(this.control, CTRL.playLo) >>> 0;
      const offsetHi = Atomics.load(this.control, CTRL.offsetHi), offsetLo = Atomics.load(this.control, CTRL.offsetLo) >>> 0;
      if ((sequence & 1) === 0 && Atomics.load(this.control, CTRL.playSeq) === sequence) {
        this.lastPlayback = hi * 4294967296 + lo;
        this.lastContextOffset = offsetHi < 0 ? void 0 : offsetHi * 4294967296 + offsetLo;
        return;
      }
    }
  }
  get outputFrames() {
    this.readPlayback();
    return this.lastPlayback;
  }
  get contextFrameOffset() {
    this.readPlayback();
    return this.lastContextOffset;
  }
  /** One writer per histogram. Fine bins below 2 ms, then 128 us and 1024 us bins; overflow uses the observed maximum. */
  recordMicros(side, microseconds) {
    const group = side === "producer" ? 0 : 1;
    const duration = Math.max(0, Math.ceil(microseconds));
    const bin = timeBin(duration);
    if (duration > Atomics.load(this.maxMicros, group)) Atomics.store(this.maxMicros, group, duration);
    Atomics.add(this.hist, group * BINS + bin, 1);
  }
  timing(side) {
    const group = side === "producer" ? 0 : 1, offset = group * BINS;
    let samples = 0;
    for (let i = 0; i < BINS; i++) samples += Atomics.load(this.hist, offset + i) >>> 0;
    const maxUs = Atomics.load(this.maxMicros, group) >>> 0;
    let accumulated = 0, p99UpperUs = 0;
    for (let i = 0; samples > 0 && i < BINS; i++) {
      accumulated += Atomics.load(this.hist, offset + i) >>> 0;
      if (accumulated >= Math.ceil(samples * 0.99)) {
        p99UpperUs = i === BINS - 1 ? maxUs : Math.min(maxUs, upperMicros(i));
        break;
      }
    }
    return { samples, p99UpperUs, maxUs };
  }
  wake() {
    Atomics.add(this.control, CTRL.wake, 1);
    Atomics.notify(this.control, CTRL.wake, 1);
  }
};

// src/transport/worklet.ts
var VaOutput = class extends AudioWorkletProcessor {
  pipe;
  outputFrame = 0;
  musicalFrame = 0;
  constructor(options) {
    super();
    this.pipe = new AudioPipe(options.processorOptions);
  }
  process(_inputs, outputs) {
    const state = Atomics.load(this.pipe.control, CTRL.active);
    if (state < 0) return false;
    const stereo = outputs[0];
    if (state === 0 || !stereo || !stereo[0] || !stereo[1]) return true;
    const clock = globalThis.performance;
    const started = clock?.now();
    const frames = stereo[0].length;
    const count = this.pipe.read(stereo[0], stereo[1]);
    if (count < frames) {
      Atomics.add(this.pipe.control, CTRL.underruns, 1);
      Atomics.add(this.pipe.control, CTRL.missingFrames, frames - count);
    }
    this.outputFrame += frames;
    this.musicalFrame += count;
    this.pipe.publishPlayback(this.outputFrame, currentFrame + frames - this.musicalFrame);
    this.pipe.wake();
    if (clock && started !== void 0) this.pipe.recordMicros("worklet", (clock.now() - started) * 1e3);
    return true;
  }
};
registerProcessor("defuss-va-output-v1", VaOutput);
export {
  VaOutput
};
