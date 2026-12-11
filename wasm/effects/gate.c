/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one gate core for all channels, one output per input channel; the detection is linked across
   every channel. All logic lives in c/effects/gate.h; the detector highpass's state per channel lives in memory
   allocated here. */
#include "../../c/effects/gate.h"
#define DAP_PARAMS DAP_GATE_PARAMS
#define DAP_INPUTS(channels) (channels)
#define DAP_OUTPUTS(channels) (channels)
#define DAP_TELEMETRY 3u /* gainReduction (dB); open and holding at the end of a process call (plans/01 A5 state trace) */
#include "../abi.h"

static dap_gate st;
static uint32_t chs;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)capacity;
  float *memory = dap_alloc(dap_gate_bytes(channels));
  if (!memory) return DAP_E_MEMORY;
  chs = channels;
  dap_gate_init(&st, sample_rate, channels, memory);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) { dap_gate_set(&st, param, value); }
static void module_reset(void) { dap_gate_reset(&st); }
static void module_process(uint32_t offset, uint32_t frames) {
  const float *in[DAP_MAX_CHANNELS];
  float *out[DAP_MAX_CHANNELS];
  for (uint32_t c = 0; c < chs; c++) in[c] = dap_in[c] + offset, out[c] = dap_out[c] + offset;
  dap_gate_process(&st, in, out, chs, frames);
  dap_tele[0] = fmaxf(dap_tele[0], dap_reduction_db(st.min_gain));
  /* the state at the block's last sample, outside the core's loop: open, and holding open past the close level */
  if (st.open) dap_tele[1] = 1.0f;
  if (st.open && st.count < st.hold) dap_tele[2] = 1.0f;
}
