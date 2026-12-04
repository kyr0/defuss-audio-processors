// Oracle cases of the filters group for the one-pole stage, the rate changers and the comb filter. Each case names the
// Vital files its module comes from. Parameter values are recorded in the port's units (src/filters/<module>.ts).
// The rate changers produce a different number of samples than they read, so their cases run their own 64-sample
// block loop and record Vital's output stream as it is: one value per output sample, both channels.
// VERIFIED: tests/filters/{onepole_filter,iir_halfband_decimator,fir_halfband_decimator,decimator,upsampler,
// comb_filter}.test.ts read these recordings.
#include "../oracle.h"

#include <cmath>
#include <stdexcept>

#include "comb_filter.h"
#include "decimator.h"
#include "fir_halfband_decimator.h"
#include "iir_halfband_decimator.h"
#include "one_pole_filter.h"
#include "upsampler.h"

using namespace oracle;
using vital::poly_float;

namespace {

// The input sample at frame i (0 after the shared signal ends) as Vital's stereo lanes (L, R, L, R).
poly_float frame(const Channels& in, int i) {
  float l = i < kFrames ? in.left[i] : 0.0f, r = i < kFrames ? in.right[i] : 0.0f;
  return poly_float(l, r, l, r);
}

double eventValue(const Run& run, const std::string& param, int block, double value) {
  for (const auto& e : run.events) {
    if (e.frame % kBlock) throw std::runtime_error("event off a block boundary: " + e.param);
    if (e.param == param && e.frame == block) value = e.value;
  }
  return value;
}

// ---- onepole_filter: Vital's OnePoleFilter::tickBasic driven with the port's coefficient ------------------------

// c/filters/onepole_filter.h's coefficient, in the same float operations: G = t / (1 + t), t = tan(pi hz / rate).
float portCoefficient(float hz) {
  float rate = (float)kSampleRate;
  hz = std::min(std::max(hz, 1.0f), std::min(20000.0f, 0.49f * rate));
  float t = std::tan((float)3.14159265358979323846 * hz / rate);
  return t / (1.0f + t);
}

Recording onePole(Run run, bool highpass, const std::function<float(int)>& cutoff) {
  vital::OnePoleFilter<> filter;
  run.sources = {"src/synthesis/filters/one_pole_filter.h"};
  const Channels& in = signal(run.input);
  std::vector<std::vector<float>> out(2, std::vector<float>(run.frames));
  for (int i = 0; i < run.frames; i++) {
    poly_float x = frame(in, i);
    poly_float y = filter.tickBasic(x, portCoefficient(cutoff(i)));
    if (highpass) y = x - y;
    out[0][i] = y[0];
    out[1][i] = y[1];
  }
  return {run, out};
}

// ---- the decimators and the upsampler -----------------------------------------------------------------------

// Feeds one 64-frame input block into `audio` and returns how many outputs a decimator by `factor` makes of it.
int feedBlock(vital::Output& audio, const Channels& in, int block, int factor) {
  for (int i = 0; i < kBlock; i++) audio.buffer[i] = frame(in, block + i);
  return kBlock / factor;
}

void capture(std::vector<std::vector<float>>& out, const vital::Output* output, int count) {
  for (int i = 0; i < count; i++) {
    out[0].push_back(output->buffer[i][0]);
    out[1].push_back(output->buffer[i][1]);
  }
}

Recording iirHalfband(Run run) {
  vital::IirHalfbandDecimator decimator;
  vital::Output audio(vital::kMaxBufferSize);
  decimator.plug(&audio, vital::IirHalfbandDecimator::kAudio);
  run.sources = {"src/synthesis/filters/iir_halfband_decimator.h", "src/synthesis/filters/iir_halfband_decimator.cpp"};
  run.note += "; the decimated stream, one value per input pair";
  const Channels& in = signal(run.input);
  std::vector<std::vector<float>> out(2);
  double sharp = run.params.at("sharp");
  for (int b = 0; b < run.frames; b += kBlock) {
    sharp = eventValue(run, "sharp", b, sharp);
    decimator.setSharpCutoff(sharp >= 0.5);
    int n = feedBlock(audio, in, b, 2);
    decimator.process(n);
    capture(out, decimator.output(), n);
  }
  return {run, out};
}

Recording firHalfband(Run run) {
  vital::FirHalfbandDecimator decimator;
  vital::Output audio(vital::kMaxBufferSize);
  decimator.plug(&audio, vital::FirHalfbandDecimator::kAudio);
  run.sources = {"src/synthesis/filters/fir_halfband_decimator.h", "src/synthesis/filters/fir_halfband_decimator.cpp"};
  run.note += "; the decimated stream, one value per input pair";
  const Channels& in = signal(run.input);
  std::vector<std::vector<float>> out(2);
  for (int b = 0; b < run.frames; b += kBlock) {
    int n = feedBlock(audio, in, b, 2);
    decimator.process(n);
    capture(out, decimator.output(), n);
  }
  return {run, out};
}

// The input stream runs at 48 kHz; the decimator's own rate is 48 kHz / 2^oversampling, from which Vital derives its
// stage count. An event changes the rate at a block boundary.
Recording decimator(Run run) {
  vital::Decimator decimator(3);
  vital::Value source(0.0f);
  source.setSampleRate(kSampleRate);
  vital::Output audio(vital::kMaxBufferSize);
  audio.owner = &source;
  decimator.plug(&audio, vital::Decimator::kAudio);
  decimator.init();
  run.sources = {"src/synthesis/filters/decimator.h", "src/synthesis/filters/decimator.cpp",
                 "src/synthesis/filters/iir_halfband_decimator.h", "src/synthesis/filters/iir_halfband_decimator.cpp"};
  run.note += "; the decimated stream, one value per group of 2^oversampling inputs";
  const Channels& in = signal(run.input);
  std::vector<std::vector<float>> out(2);
  int oversampling = (int)run.params.at("oversampling");
  for (int b = 0; b < run.frames; b += kBlock) {
    oversampling = (int)eventValue(run, "oversampling", b, oversampling);
    decimator.setSampleRate(kSampleRate >> oversampling);
    int n = feedBlock(audio, in, b, 1 << oversampling);
    decimator.process(n);
    capture(out, decimator.output(), n);
  }
  return {run, out};
}

// Vital's Upsampler fed with every 2^oversampling-th input sample (frames 0, F, 2F, ...), which is how the port reads
// its input stream; the output has one value per input frame.
Recording upsampler(Run run) {
  vital::Upsampler upsampler;
  vital::Output audio(vital::kMaxBufferSize);
  upsampler.plug(&audio, vital::Upsampler::kAudio);
  run.sources = {"src/synthesis/filters/upsampler.h", "src/synthesis/filters/upsampler.cpp"};
  run.note += "; Vital is fed every 2^oversampling-th input sample, starting at frame 0";
  const Channels& in = signal(run.input);
  std::vector<std::vector<float>> out(2);
  int oversampling = (int)run.params.at("oversampling");
  for (int b = 0; b < run.frames; b += kBlock) {
    oversampling = (int)eventValue(run, "oversampling", b, oversampling);
    int factor = 1 << oversampling;
    upsampler.setOversampleAmount(factor);
    int n = kBlock / factor;
    for (int i = 0; i < n; i++) audio.buffer[i] = frame(in, b + i * factor);
    upsampler.process(n);
    capture(out, upsampler.output(), kBlock);
  }
  return {run, out};
}

Run run(const std::string& input, std::map<std::string, double> params, std::vector<Event> events,
        const std::string& note) {
  Run r;
  r.input = input;
  r.params = std::move(params);
  r.events = std::move(events);
  r.note = note;
  return r;
}

}  // namespace

ORACLE_CASE("filters/onepole_filter", "lowpass") {
  return onePole(run("noise", {{"mode", 0}, {"cutoff", 1000}}, {},
                     "tickBasic with the port's 1 kHz coefficient G = t / (1 + t), t = tanf(pi 1000 / 48000)"),
                 false, [](int) { return 1000.0f; });
}
ORACLE_CASE("filters/onepole_filter", "highpass") {
  return onePole(run("noise", {{"mode", 1}, {"cutoff", 100}}, {},
                     "x minus tickBasic with the port's 100 Hz coefficient (the comb filter's highpass)"),
                 true, [](int) { return 100.0f; });
}
ORACLE_CASE("filters/onepole_filter", "modulated") {
  return onePole(run("noise", {{"mode", 0}, {"cutoff", 100}}, {},
                     "lowpass with the cutoff changed on every sample: 100 + 2.4 n Hz at sample n, computed in double "
                     "and rounded to float"),
                 false, [](int i) { return (float)(100.0 + 2.4 * i); });
}

ORACLE_CASE("filters/iir_halfband_decimator", "sweep") {
  return iirHalfband(run("sweep", {{"sharp", 0}}, {}, "order 9: a 20 Hz to 20 kHz sweep, folded above 12 kHz"));
}
ORACLE_CASE("filters/iir_halfband_decimator", "sweep_sharp") {
  return iirHalfband(run("sweep", {{"sharp", 1}}, {}, "order 25: the same sweep, a narrower transition band"));
}
ORACLE_CASE("filters/iir_halfband_decimator", "impulse") {
  return iirHalfband(run("impulse", {{"sharp", 1}}, {}, "order 25: the impulse response of the even branch"));
}
ORACLE_CASE("filters/iir_halfband_decimator", "switch") {
  return iirHalfband(run("noise", {{"sharp", 0}}, {{2048, "sharp", 1}, {3072, "sharp", 0}},
                         "noise; sharp from frame 2048, plain again from 3072, memories kept"));
}

ORACLE_CASE("filters/fir_halfband_decimator", "sweep") {
  return firHalfband(run("sweep", {}, {}, "a 20 Hz to 20 kHz sweep, folded above 12 kHz"));
}
ORACLE_CASE("filters/fir_halfband_decimator", "impulse") {
  return firHalfband(run("impulse", {}, {}, "the even coefficients, then zeros"));
}
ORACLE_CASE("filters/fir_halfband_decimator", "noise") {
  return firHalfband(run("noise", {}, {}, "noise, different per channel"));
}

ORACLE_CASE("filters/decimator", "sweep_2x") {
  return decimator(run("sweep", {{"oversampling", 1}}, {}, "one sharp stage: decimation by 2 of a 20 Hz to 20 kHz sweep"));
}
ORACLE_CASE("filters/decimator", "sweep_4x") {
  return decimator(run("sweep", {{"oversampling", 2}}, {}, "a plain stage, then a sharp one: decimation by 4"));
}
ORACLE_CASE("filters/decimator", "noise_8x") {
  return decimator(run("noise", {{"oversampling", 3}}, {}, "two plain stages, then a sharp one: decimation by 8"));
}
ORACLE_CASE("filters/decimator", "switch") {
  return decimator(run("noise", {{"oversampling", 2}},
                       {{1024, "oversampling", 0}, {2048, "oversampling", 2}, {3072, "oversampling", 1}},
                       "by 4, pass-through from frame 1024, by 4 again from 2048 without a reset (Vital keeps the "
                       "stage count across 0), by 2 from 3072 with a reset"));
}

ORACLE_CASE("filters/upsampler", "sine_2x") {
  return upsampler(run("sine", {{"oversampling", 1}}, {}, "a 440 Hz sine, every second sample repeated twice"));
}
ORACLE_CASE("filters/upsampler", "sweep_8x") {
  return upsampler(run("sweep", {{"oversampling", 3}}, {}, "a sweep, every eighth sample repeated eight times"));
}
ORACLE_CASE("filters/upsampler", "switch") {
  return upsampler(run("noise", {{"oversampling", 2}}, {{2048, "oversampling", 0}, {3072, "oversampling", 3}},
                       "noise by 4, pass-through from frame 2048, by 8 from 3072"));
}
