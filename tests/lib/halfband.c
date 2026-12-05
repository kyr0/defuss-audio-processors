/* Test-only module for tests/lib/halfband.test.ts, compiled by tests/cc.ts: c/lib/halfband.h's design function and
   its up/downsamplers on lane 0 (lanes 1 to 3 carry the same signal scaled by 2, -1 and 0, which must not matter). */
#include "../../c/lib/halfband.h"

#define EXPORT(name) __attribute__((export_name(#name)))
#define N 16384
static double coefs[DAP_HALFBAND_MAX_COEFS];
static float a[8 * N], o[8 * N];
static float lanes[3][8 * N];
EXPORT(coefs_ptr) double *coefs_ptr(void) { return coefs; }
EXPORT(a_ptr) float *a_ptr(void) { return a; }
EXPORT(o_ptr) float *o_ptr(void) { return o; }
EXPORT(lane_ptr) float *lane_ptr(int l) { return lanes[l]; }

EXPORT(design) void design(int n, double transition) { dap_halfband_design(coefs, (uint32_t)n, transition); }
EXPORT(attenuation) double attenuation(int n, double transition) { return dap_halfband_attenuation((uint32_t)n, transition); }

/* a[0 .. n) upsampled by 2^stages into o[], every lane recorded. */
EXPORT(up) void up(int stages, int n) {
  dap_oversampler os;
  dap_oversampler_init(&os, (uint32_t)stages);
  int f = 1 << stages;
  for (int i = 0; i < n; i++) {
    dap_v4 out[8];
    dap_oversampler_up(&os, (dap_v4){ a[i], 2.0f * a[i], -a[i], 0.0f }, out);
    for (int j = 0; j < f; j++) {
      o[i * f + j] = out[j][0];
      lanes[0][i * f + j] = out[j][1];
      lanes[1][i * f + j] = out[j][2];
      lanes[2][i * f + j] = out[j][3];
    }
  }
}

/* a[0 .. n * 2^stages) downsampled by 2^stages into o[0 .. n). */
EXPORT(down) void down(int stages, int n) {
  dap_oversampler os;
  dap_oversampler_init(&os, (uint32_t)stages);
  int f = 1 << stages;
  for (int i = 0; i < n; i++) {
    dap_v4 in[8];
    for (int j = 0; j < f; j++) in[j] = (dap_v4){ a[i * f + j], 2.0f * a[i * f + j], -a[i * f + j], 0.0f };
    dap_v4 y = dap_oversampler_down(&os, in);
    o[i] = y[0];
    lanes[0][i] = y[1];
    lanes[1][i] = y[2];
    lanes[2][i] = y[3];
  }
}
