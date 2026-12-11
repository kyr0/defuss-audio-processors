/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: a gate keyed by another signal (plans/01-existing-processors-20261210-bfd26955.md A5: "a keyed
   4-in/2-out wrapper feeds it the external key and applies the gain to program L/R"). Inputs: audio left, audio
   right, key left, key right; outputs: the audio's left and right. The detection, the hold, the expander and the gain
   step are the gate's own (c/effects/gate.h, dap_gate_tick, the same parameters in the same order); only what the
   detector hears changes: the key's two channels, linked by their larger |x|, through the key highpass when it is
   on. The gate module keeps its per-channel layout and its loops; this one has a loop of its own.
   Telemetry: gainReduction (dB), and open and holding, 1 when the gate was open, or holding open after the key fell
   below the close level, on any sample since the last read: the state trace a view shows. */
#include "../../c/effects/gate.h"
#define DAP_PARAMS DAP_GATE_PARAMS
#define DAP_INPUTS(channels) 4u
#define DAP_OUTPUTS(channels) 2u
#define DAP_TELEMETRY 3u /* gainReduction (dB), open, holding */
#include "../abi.h"

static dap_gate st;
static float key_state[4];

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)channels, (void)capacity;
  dap_gate_init(&st, sample_rate, 2u, key_state);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) { dap_gate_set(&st, param, value); }
static void module_reset(void) { dap_gate_reset(&st); }
static void module_process(uint32_t offset, uint32_t frames) {
  if (!frames) return;
  const float *in_l = dap_in[0] + offset, *in_r = dap_in[1] + offset, *key_l = dap_in[2] + offset, *key_r = dap_in[3] + offset;
  float *out_l = dap_out[0] + offset, *out_r = dap_out[1] + offset;
  /* as dap_gate_process: a glide at rest is read once a block, so a later set glides */
  int glides = dap_smooth2_moving(&st.glide_attack) | dap_smooth2_moving(&st.glide_release);
  if (!glides) (void)dap_smooth2_next(&st.glide_attack), (void)dap_smooth2_next(&st.glide_release);
  const int keyed = st.key_hz >= DAP_GATE_KEY_MIN;
  const dap_dyn_svf hp = st.key;
  float attack = st.attack, release = st.release, least = 1.0f, open = dap_tele[1], holding = dap_tele[2];
  for (uint32_t i = 0; i < frames; i++) {
    float l = dap_dyn_sane(key_l[i]), r = dap_dyn_sane(key_r[i]);
    if (keyed) {
      float low, band = dap_dyn_svf_tick(&hp, key_state, l, &low);
      l = l - hp.k * band - low;
      band = dap_dyn_svf_tick(&hp, key_state + 2, r, &low);
      r = r - hp.k * band - low;
    }
    float level = fmaxf(fabsf(l), fabsf(r));
    if (glides) attack = dap_smooth2_next(&st.glide_attack), release = dap_smooth2_next(&st.glide_release);
    float gain = dap_gate_tick(&st, level, attack, release);
    out_l[i] = in_l[i] * gain;
    out_r[i] = in_r[i] * gain;
    least = gain < least ? gain : least;
    if (st.open) open = 1.0f;
    if (st.open && st.count < st.hold) holding = 1.0f;
  }
  if (keyed)
    for (uint32_t k = 0; k < 4u; k++) key_state[k] = dap_dyn_flush(key_state[k]);
  st.min_gain = least;
  dap_tele[0] = fmaxf(dap_tele[0], dap_reduction_db(least));
  dap_tele[1] = open, dap_tele[2] = holding;
}
