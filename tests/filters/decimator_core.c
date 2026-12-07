/* Test-only module: drives one dap_decimator for tests/filters/decimator.test.ts, which reads the core's decimated
   sample y (Vital's output) after every frame. Compiled by tests/cc.ts. */
#include "../../c/filters/decimator.h"

#define EXPORT(name) __attribute__((export_name(#name)))

static dap_decimator d;
EXPORT(init) void t_init(void) { dap_decimator_init(&d, 48000.0f); }
EXPORT(set) void t_set(float oversampling) { dap_decimator_set(&d, DAP_DECIMATOR_OVERSAMPLING, oversampling); }
EXPORT(tick) float t_tick(float x) {
  dap_decimator_tick(&d, x);
  return d.y;
}
