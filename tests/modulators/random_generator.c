/* Test-only exports of c/vital/random_generator.h for tests/modulators/random_generator.test.ts. */
#include "../../c/vital/random_generator.h"

#define EXPORT(name) __attribute__((export_name(#name)))

static dap_vital_random_generator g;

EXPORT(seed) void seed(uint32_t s, float min, float max) { dap_vital_random_init(&g, min, max, s); }
EXPORT(draw) uint32_t draw(void) { return dap_vital_mt19937(&g); }
EXPORT(next) float next(void) { return dap_vital_random_next(&g); }
