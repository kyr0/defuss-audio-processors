import { l as load } from '../offline-D-rvm5NB.js';
import '../engine-DzR_yWgX.js';
import '../spec-Bbndk8nJ.js';

const wasm = new URL("../../wasm/analysis/fft.wasm", import.meta.url);
class FFT {
  size;
  /** `size` real samples, inside Wasm memory. */
  time;
  /** `size` floats, inside Wasm memory: [0] is bin 0 (DC), [1] is bin size/2 (Nyquist), both real; then the real and
   * imaginary parts of bins 1 to size/2 - 1. Bin k is the frequency k * sampleRate / size. */
  spectrum;
  ex;
  /** `size`: a multiple of 32 whose other prime factors are 2, 3 and 5 (32, 48, 64, 96, ..., 512, ..., 4096, ...). */
  constructor(module, size) {
    this.ex = new WebAssembly.Instance(module, {}).exports;
    const status = Number.isInteger(size) && size > 0 && size <= 2 ** 26 ? this.ex.fft_init(size) : -2;
    if (status === -2) throw new RangeError(`fft: no real transform of size ${size}; use a multiple of 32 with factors 2, 3, 5`);
    if (status !== 0) throw new RangeError(`fft: init failed (${status})`);
    this.size = size;
    this.time = new Float32Array(this.ex.memory.buffer, this.ex.fft_time(), size);
    this.spectrum = new Float32Array(this.ex.memory.buffer, this.ex.fft_spectrum(), size);
  }
  /** time -> spectrum; `time` is kept. Returns `spectrum`. */
  forward() {
    this.ex.fft_forward();
    return this.spectrum;
  }
  /** spectrum -> time, unscaled; `spectrum` is kept. Returns `time`. */
  inverse() {
    this.ex.fft_inverse();
    return this.time;
  }
}
const fft = {
  wasm,
  /** Compiles (once) and returns the FFT's Wasm module. */
  load: () => load({ wasm }),
  /** A transform of `size` points in its own Wasm instance. */
  create: async (size) => new FFT(await load({ wasm }), size)
};
const { create } = fft;

export { FFT, create, fft };
