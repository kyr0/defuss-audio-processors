/* Test-only module: exports the functions of c/lib/dynamics.h one by one for tests/lib/dynamics.test.ts. Compiled by
   tests/cc.ts like the processor modules. */
#include "../../c/lib/dynamics.h"

#define EXPORT(name) __attribute__((export_name(#name)))

EXPORT(db) float t_db(float m) { return dap_dyn_db(m); }
EXPORT(power_db) float t_power_db(float p) { return dap_dyn_power_db(p); }
EXPORT(gain) float t_gain(float db) { return dap_dyn_gain(db); }
EXPORT(coefficient) float t_coefficient(float seconds, float sample_rate) { return dap_dyn_coefficient(seconds, sample_rate); }
static dap_dyn_follower follower;
EXPORT(follow) float t_follow(float input, float attack, float release) { return dap_dyn_follow(&follower, input, attack, release); }
EXPORT(follow_reset) void t_follow_reset(void) { follower.input = follower.distance = 0.0f; }
EXPORT(reduction) float t_reduction(float level, float threshold, float ratio, float knee) {
  dap_dyn_curve c;
  dap_dyn_curve_set(&c, threshold, ratio, knee);
  return dap_dyn_reduction(&c, level);
}
static dap_smooth2 glide;
EXPORT(glide_init) void t_glide_init(float coefficient, float sample_rate) { dap_dyn_glide_init(&glide, coefficient, sample_rate); }
EXPORT(glide_set) void t_glide_set(float coefficient) { dap_smooth2_set(&glide, coefficient); }
EXPORT(glide_next) float t_glide_next(void) { return dap_smooth2_next(&glide); }
