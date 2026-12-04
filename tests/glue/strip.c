/* The README's glue example: two cores fused into one per-sample loop, outside this package's processors. */
#include "../../c/saturate.h"
#include "../../c/svf.h"

typedef struct { dap_svf tone; dap_saturate drive; } channel_strip;

static void strip_process(channel_strip *s, const float *in, float *out, uint32_t n) {
  for (uint32_t i = 0; i < n; i++) out[i] = dap_svf_tick(&s->tone, dap_saturate_tick_tanh(&s->drive, in[i]));
}

static channel_strip strip;
static float in[4096], out[4096];

__attribute__((export_name("setup"))) float *setup(float sample_rate, float cutoff, float drive_db) {
  dap_svf_init(&strip.tone, sample_rate);
  dap_svf_set(&strip.tone, DAP_SVF_CUTOFF, cutoff);
  dap_saturate_init(&strip.drive, sample_rate);
  dap_saturate_set(&strip.drive, DAP_SATURATE_DRIVE, drive_db);
  return in;
}

__attribute__((export_name("run"))) float *run(uint32_t n) {
  strip_process(&strip, in, out, n);
  return out;
}
