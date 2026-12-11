/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one clipper for all channels, one output per input channel, the channels in the lanes of f32x4
   vectors. All logic lives in c/effects/clipper.h; the oversampling filters come from one allocation sized by the
   channel count.
   Telemetry (plans/01-existing-processors-20261210-bfd26955.md A5: "add clipped-sample count and true in/out peaks"),
   measured here around the core, so its tuned loops stay as they were: clippedSamples, the input samples (each
   channel's) whose driven value leaves the curve's line, |drive x| > k with k = (1 - knee) ceiling at the set values
   (the curve's own definition, c/effects/clipper.h), summed since the last clear; inputPeak and outputPeak, the
   largest |sample| in and out (linear, full scale 1); outputTruePeak, the largest BS.1770-4 Annex 2 reading of the
   output (c/lib/true_peak.h, linear), independent of the core's sample-domain ceiling. */
#include "../../c/effects/clipper.h"
#include "../../c/lib/true_peak.h"
#define DAP_PARAMS DAP_CLIPPER_PARAMS
#define DAP_INPUTS(channels) (channels)
#define DAP_OUTPUTS(channels) (channels)
#define DAP_TELEMETRY 4u /* clippedSamples (a sum), inputPeak, outputPeak, outputTruePeak (linear) */
#include "../abi.h"

static dap_clipper clipper;
static uint32_t chs;
static dap_true_peak meters[DAP_MAX_CHANNELS];

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)capacity;
  void *memory = dap_alloc(dap_clipper_bytes(channels, sample_rate));
  if (!memory) return DAP_E_MEMORY;
  chs = channels;
  dap_clipper_init(&clipper, sample_rate, channels, memory);
  for (uint32_t c = 0; c < channels; c++) dap_true_peak_init(&meters[c], sample_rate);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) { dap_clipper_set(&clipper, param, value); }
static void module_reset(void) {
  dap_clipper_reset(&clipper);
  for (uint32_t c = 0; c < chs; c++) dap_true_peak_reset(&meters[c]);
}
static void module_process(uint32_t offset, uint32_t frames) {
  const float *in[DAP_MAX_CHANNELS];
  float *out[DAP_MAX_CHANNELS];
  for (uint32_t c = 0; c < chs; c++) in[c] = dap_in[c] + offset, out[c] = dap_out[c] + offset;
  const float g = clipper.gain, k = clipper.k;
  uint32_t clipped = 0;
  float peak_in = dap_tele[1];
  for (uint32_t c = 0; c < chs; c++)
    for (uint32_t i = 0; i < frames; i++) {
      float a = fabsf(in[c][i]);
      peak_in = fmaxf(peak_in, a);
      clipped += a * g > k;
    }
  dap_clipper_process(&clipper, in, out, chs, frames);
  float peak_out = dap_tele[2], true_out = dap_tele[3];
  for (uint32_t c = 0; c < chs; c++)
    for (uint32_t i = 0; i < frames; i++) {
      float y = out[c][i];
      peak_out = fmaxf(peak_out, fabsf(y));
      true_out = fmaxf(true_out, dap_true_peak4_tick(&meters[c], y));
    }
  dap_tele[0] += (float)clipped;
  dap_tele[1] = peak_in, dap_tele[2] = peak_out, dap_tele[3] = true_out;
}
