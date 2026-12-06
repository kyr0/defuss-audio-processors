/* Test-only module: drives one smoother of c/lib/smooth.h for tests/lib/smooth.test.ts. Compiled by tests/cc.ts. */
#include "../../c/lib/smooth.h"

#define EXPORT(name) __attribute__((export_name(#name)))

static dap_smooth s;
EXPORT(coefficient) float t_coefficient(float seconds, float sample_rate) { return dap_smooth_coefficient(seconds, sample_rate); }
EXPORT(coefficient2) float t_coefficient2(float seconds, float sample_rate) { return dap_smooth_coefficient2(seconds, sample_rate); }
EXPORT(init) void t_init(float value, float a, float snap) { dap_smooth_init(&s, value, a, snap); }
EXPORT(set) void t_set(float target) { dap_smooth_set(&s, target); }
EXPORT(reset) void t_reset(void) { dap_smooth_reset(&s); }
EXPORT(next) float t_next(void) { return dap_smooth_next(&s); }
EXPORT(moving) int t_moving(void) { return dap_smooth_moving(&s); }
EXPORT(value) float t_value(void) { return s.value; }

static dap_smooth2 s2;
EXPORT(init2) void t_init2(float value, float a, float snap) { dap_smooth2_init(&s2, value, a, snap); }
EXPORT(set2) void t_set2(float target) { dap_smooth2_set(&s2, target); }
EXPORT(next2) float t_next2(void) { return dap_smooth2_next(&s2); }
EXPORT(moving2) int t_moving2(void) { return dap_smooth2_moving(&s2); }
EXPORT(value2) float t_value2(void) { return s2.value; }
