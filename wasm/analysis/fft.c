/* FFT module: one real transform whose size is fixed at init, with a time buffer and a spectrum buffer at addresses
   that never move. It is not a processor, so it skips the processor ABI and shares only module.h. Compiled with
   c/pffft/pffft.c. VERIFIED: tests/analysis/fft.test.ts drives every export. */
#include "../../c/analysis/fft.h"
#include "../module.h"

static dap_fft fft;
static float *time_buf, *spectrum_buf;

/* Size n: a multiple of 32 whose other factors are 2, 3 and 5. Returns a DAP_* status. */
DAP_EXPORT(fft_init) int fft_init(uint32_t n) {
  if (fft.setup) return DAP_E_AGAIN;
  size_t bytes = dap_fft_bytes(n);
  if (!bytes) return DAP_E_ARGS;
  dap_heap = (uintptr_t)&__heap_base;
  void *memory = dap_alloc(bytes);
  if (!memory || !(time_buf = dap_alloc(n * sizeof(float))) || !(spectrum_buf = dap_alloc(n * sizeof(float))))
    return DAP_E_MEMORY;
  return dap_fft_init(&fft, n, memory) ? DAP_E_ARGS : DAP_OK;
}

DAP_EXPORT(fft_time) float *fft_time(void) { return time_buf; }
DAP_EXPORT(fft_spectrum) float *fft_spectrum(void) { return spectrum_buf; }

/* time -> spectrum, in the order of dap_fft_forward; time is kept. */
DAP_EXPORT(fft_forward) void fft_forward(void) {
  if (fft.setup) dap_fft_forward(&fft, time_buf, spectrum_buf);
}

/* spectrum -> time, unscaled; spectrum is kept. */
DAP_EXPORT(fft_inverse) void fft_inverse(void) {
  if (fft.setup) dap_fft_inverse(&fft, spectrum_buf, time_buf);
}
