/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one transient shaper core (c/effects/transient_shaper.h) for all channels, one output per input
   channel, the detection linked across every channel. The core's 20 ms window lives in memory allocated here.
   Telemetry (plans/01-existing-processors-20261210-bfd26955.md A5: "expose attack/sustain detector traces"): the
   attack difference E - A and the sustain difference R - E in dB, each capped at 24 dB as the gain uses them, read
   from the followers' state at the end of every process call (their last sample) and kept at their largest since the
   last read; at the engine's blocks of up to 128 frames (2.7 ms at 48 kHz) a trace for a view, not every sample's
   value, which the core's loop does not have to track. */
#include "../../c/effects/transient_shaper.h"
#define DAP_PARAMS DAP_TRANSIENT_SHAPER_PARAMS
#define DAP_INPUTS(channels) (channels)
#define DAP_OUTPUTS(channels) (channels)
#define DAP_TELEMETRY 2u /* attackDifference, sustainDifference (dB) */
#include "../abi.h"

static dap_transient_shaper st;
static uint32_t chs;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)capacity;
  void *memory = dap_alloc(dap_transient_shaper_bytes(sample_rate));
  if (!memory) return DAP_E_MEMORY;
  chs = channels;
  dap_transient_shaper_init(&st, sample_rate, memory);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) { dap_transient_shaper_set(&st, param, value); }
static void module_reset(void) { dap_transient_shaper_reset(&st); }
static void module_process(uint32_t offset, uint32_t frames) {
  const float *in[DAP_MAX_CHANNELS];
  float *out[DAP_MAX_CHANNELS];
  for (uint32_t c = 0; c < chs; c++) in[c] = dap_in[c] + offset, out[c] = dap_out[c] + offset;
  dap_transient_shaper_process(&st, in, out, chs, frames);
  /* the followers' last sample: E is their input, A and R their values (input + distance) */
  float e = dap_dyn_db(st.a.input), attack = e - dap_dyn_db(st.a.input + st.a.distance), sustain = dap_dyn_db(st.r.input + st.r.distance) - e;
  attack = attack < DAP_TRANSIENT_SHAPER_LIMIT ? attack : DAP_TRANSIENT_SHAPER_LIMIT;
  sustain = sustain < DAP_TRANSIENT_SHAPER_LIMIT ? sustain : DAP_TRANSIENT_SHAPER_LIMIT;
  dap_tele[0] = fmaxf(dap_tele[0], attack);
  dap_tele[1] = fmaxf(dap_tele[1], sustain);
}
