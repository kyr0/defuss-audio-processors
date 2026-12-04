/* What every Wasm module shares: the export attribute, the status codes of its init function and a bump allocator.
   Memory starts at __heap_base, grows by whole pages and is never freed, because an instance lives as long as its
   memory. Modules allocate only while they initialize, so addresses that JavaScript holds as typed-array views stay
   valid. The processor ABI (abi.h) and the FFT module (fft.c) include it. VERIFIED: the five modules that predate
   fft.c compile to the same bytes as when abi.h held these lines. */
#ifndef DAP_MODULE_H
#define DAP_MODULE_H

#include <stddef.h>
#include <stdint.h>

#define DAP_EXPORT(name) __attribute__((export_name(#name)))

enum { DAP_OK = 0, DAP_E_AGAIN = -1, DAP_E_ARGS = -2, DAP_E_MEMORY = -3 };

extern unsigned char __heap_base;
static uintptr_t dap_heap;

/* 16-byte aligned, zeroed (fresh pages), never freed: instances live as long as their memory. */
static void *dap_alloc(size_t bytes) {
  uintptr_t p = (dap_heap + 15u) & ~(uintptr_t)15u, end = p + bytes;
  uintptr_t have = (uintptr_t)__builtin_wasm_memory_size(0) * 65536u;
  if (end > have && __builtin_wasm_memory_grow(0, (end - have + 65535u) / 65536u) == (size_t)-1) return 0;
  dap_heap = end;
  return (void *)p;
}

#endif
