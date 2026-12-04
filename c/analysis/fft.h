/* Real FFT core over the vendored PFFFT (c/pffft/, link c/pffft/pffft.c). Like the other cores it allocates nothing:
   the PFFFT setup and the scratch buffer are carved from one caller-owned block, and every transform passes that
   scratch, because PFFFT otherwise puts n floats on the stack, which for n = 4096 is the whole 16 KiB stack of a
   module. Transforms are unscaled, as in PFFFT: inverse(forward(x)) = n * x. VERIFIED: tests/analysis/fft.test.ts compares
   forward and inverse with a double-precision DFT for n = 32 to 4096. */
#ifndef DAP_FFT_H
#define DAP_FFT_H

#include "../dap.h"
#include "../pffft/pffft.h"

typedef struct {
  PFFFT_Setup *setup;
  float *work; /* n floats of scratch for every transform */
  uint32_t n;
} dap_fft;

/* Bytes of caller memory a size-n transform needs; 0 when PFFFT has no real transform of size n (n must be a
   multiple of 32 whose other factors are 2, 3 and 5). */
DAP_INLINE size_t dap_fft_bytes(uint32_t n) {
  size_t setup = n <= (1u << 26) ? pffft_setup_bytes((int)n, PFFFT_REAL) : 0;
  return setup ? setup + n * sizeof(float) : 0;
}

/* Builds a size-n transform in `memory` (dap_fft_bytes(n) bytes, 16-byte aligned). Returns 0, or -1 for an
   invalid size or a misaligned block. */
DAP_INLINE int dap_fft_init(dap_fft *f, uint32_t n, void *memory) {
  size_t bytes = dap_fft_bytes(n);
  f->setup = bytes ? pffft_init_setup(memory, (int)n, PFFFT_REAL) : 0;
  if (!f->setup) return -1;
  f->work = (float *)((char *)memory + (bytes - n * sizeof(float)));
  f->n = n;
  return 0;
}

/* Forward transform of n real samples into the canonical order: out[0] = bin 0 (DC), out[1] = bin n/2 (Nyquist),
   then the real and imaginary parts of bins 1 to n/2 - 1. `in` and `out` may be the same buffer. */
DAP_INLINE void dap_fft_forward(const dap_fft *f, const float *in, float *out) {
  pffft_transform_ordered(f->setup, in, out, f->work, PFFFT_FORWARD);
}

/* Inverse of dap_fft_forward, unscaled. `in` and `out` may be the same buffer. */
DAP_INLINE void dap_fft_inverse(const dap_fft *f, const float *in, float *out) {
  pffft_transform_ordered(f->setup, in, out, f->work, PFFFT_BACKWARD);
}

/* Circular convolution of a and b (n samples each), scaled by `scale`, written over a; b is destroyed. It runs in
   PFFFT's internal spectrum order, which skips both reorderings: two forward transforms, one product, one inverse. */
DAP_INLINE void dap_fft_convolve(const dap_fft *f, float *a, float *b, float scale) {
  pffft_transform(f->setup, a, a, f->work, PFFFT_FORWARD);
  pffft_transform(f->setup, b, b, f->work, PFFFT_FORWARD);
  pffft_zconvolve_scale(f->setup, a, b, a, scale);
  pffft_transform(f->setup, a, a, f->work, PFFFT_BACKWARD);
}

#endif
