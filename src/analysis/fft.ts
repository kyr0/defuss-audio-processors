/** Real FFT of one fixed size in Wasm, computed by the vendored PFFFT with SIMD. Fill `time`, call `forward()`, read
 * `spectrum`; `inverse()` goes back. Transforms are unscaled, as in PFFFT: inverse(forward(x)) = size * x.
 * VERIFIED: tests/analysis/fft.test.ts compares both directions with a double-precision DFT for sizes 32 to 4096. */
import { load as loadWasm } from '../offline.ts';

interface Exports {
  memory: WebAssembly.Memory;
  fft_init(size: number): number;
  fft_time(): number;
  fft_spectrum(): number;
  fft_forward(): void;
  fft_inverse(): void;
}

const wasm = new URL('../../wasm/analysis/fft.wasm', import.meta.url);

export class FFT {
  readonly size: number;
  /** `size` real samples, inside Wasm memory. */
  readonly time: Float32Array;
  /** `size` floats, inside Wasm memory: [0] is bin 0 (DC), [1] is bin size/2 (Nyquist), both real; then the real and
   * imaginary parts of bins 1 to size/2 - 1. Bin k is the frequency k * sampleRate / size. */
  readonly spectrum: Float32Array;
  private readonly ex: Exports;

  /** `size`: a multiple of 32 whose other prime factors are 2, 3 and 5 (32, 48, 64, 96, ..., 512, ..., 4096, ...). */
  constructor(module: WebAssembly.Module, size: number) {
    this.ex = new WebAssembly.Instance(module, {}).exports as unknown as Exports;
    const status = Number.isInteger(size) && size > 0 && size <= 2 ** 26 ? this.ex.fft_init(size) : -2;
    if (status === -2) throw new RangeError(`fft: no real transform of size ${size}; use a multiple of 32 with factors 2, 3, 5`);
    if (status !== 0) throw new RangeError(`fft: init failed (${status})`);
    this.size = size;
    // Memory grows only inside fft_init, so these views stay valid for the instance's life.
    this.time = new Float32Array(this.ex.memory.buffer, this.ex.fft_time(), size);
    this.spectrum = new Float32Array(this.ex.memory.buffer, this.ex.fft_spectrum(), size);
  }

  /** time -> spectrum; `time` is kept. Returns `spectrum`. */
  forward(): Float32Array {
    this.ex.fft_forward();
    return this.spectrum;
  }

  /** spectrum -> time, unscaled; `spectrum` is kept. Returns `time`. */
  inverse(): Float32Array {
    this.ex.fft_inverse();
    return this.time;
  }
}

export const fft = {
  wasm,
  /** Compiles (once) and returns the FFT's Wasm module. */
  load: () => loadWasm({ wasm }),
  /** A transform of `size` points in its own Wasm instance. */
  create: async (size: number) => new FFT(await loadWasm({ wasm }), size),
};
export const { create } = fft;
