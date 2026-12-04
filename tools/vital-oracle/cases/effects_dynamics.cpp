// Oracle cases of the Linkwitz-Riley crossover (filters group) and of the compressor and distortion (effects group).
// Parameter names and units are the ports' (src/filters/linkwitz_riley_filter.ts, src/effects/compressor.ts,
// src/effects/distortion.ts); the values are what Vital's processors receive.
// VERIFIED: a full `make oracle` after the merge (2026-12-04) rewrote these 19 recordings byte for byte.
#include "../oracle.h"

#include "compressor.h"
#include "distortion.h"
#include "linkwitz_riley_filter.h"

using namespace oracle;

namespace {

// Vital fixes the crossover frequency when it constructs the filter, so each case builds its own; the "cutoff" Value
// only carries the parameter into the recording.
Recording linkwitzRiley(float cutoff, const std::string& input, const std::string& note) {
  vital::LinkwitzRileyFilter filter(cutoff);
  filter.setSampleRate(kSampleRate);
  vital::Value unplugged(cutoff);
  Run run;
  run.input = input;
  run.params = {{"cutoff", cutoff}};
  run.values = {{"cutoff", &unplugged}};
  run.note = note + "; channels: low L, low R, high L, high R";
  run.sources = {"src/synthesis/filters/linkwitz_riley_filter.h", "src/synthesis/filters/linkwitz_riley_filter.cpp"};
  auto output = drive(filter, vital::LinkwitzRileyFilter::kAudio, run, {{0, 0}, {0, 1}, {1, 0}, {1, 1}});
  return {run, output};
}

// MultibandCompressor inputs by the port's parameter name, and Vital's preset defaults (src/common/
// synth_parameters.cpp at the vendored commit, not vendored), which every case starts from: an unset Value reads 0.
const std::vector<std::pair<std::string, int>> kCompressorInputs = {
  {"lowUpperRatio", vital::MultibandCompressor::kLowUpperRatio},
  {"bandUpperRatio", vital::MultibandCompressor::kBandUpperRatio},
  {"highUpperRatio", vital::MultibandCompressor::kHighUpperRatio},
  {"lowLowerRatio", vital::MultibandCompressor::kLowLowerRatio},
  {"bandLowerRatio", vital::MultibandCompressor::kBandLowerRatio},
  {"highLowerRatio", vital::MultibandCompressor::kHighLowerRatio},
  {"lowUpperThreshold", vital::MultibandCompressor::kLowUpperThreshold},
  {"bandUpperThreshold", vital::MultibandCompressor::kBandUpperThreshold},
  {"highUpperThreshold", vital::MultibandCompressor::kHighUpperThreshold},
  {"lowLowerThreshold", vital::MultibandCompressor::kLowLowerThreshold},
  {"bandLowerThreshold", vital::MultibandCompressor::kBandLowerThreshold},
  {"highLowerThreshold", vital::MultibandCompressor::kHighLowerThreshold},
  {"lowGain", vital::MultibandCompressor::kLowOutputGain},
  {"bandGain", vital::MultibandCompressor::kBandOutputGain},
  {"highGain", vital::MultibandCompressor::kHighOutputGain},
  {"attack", vital::MultibandCompressor::kAttack},
  {"release", vital::MultibandCompressor::kRelease},
  {"enabledBands", vital::MultibandCompressor::kEnabledBands},
  {"mix", vital::MultibandCompressor::kMix},
};
const std::map<std::string, double> kCompressorDefaults = {
  {"lowUpperRatio", 0.9}, {"bandUpperRatio", 0.857}, {"highUpperRatio", 1.0},
  {"lowLowerRatio", 0.8}, {"bandLowerRatio", 0.8}, {"highLowerRatio", 0.8},
  {"lowUpperThreshold", -28.0}, {"bandUpperThreshold", -25.0}, {"highUpperThreshold", -30.0},
  {"lowLowerThreshold", -35.0}, {"bandLowerThreshold", -36.0}, {"highLowerThreshold", -35.0},
  {"lowGain", 16.3}, {"bandGain", 11.7}, {"highGain", 16.3},
  {"attack", 0.5}, {"release", 0.5}, {"enabledBands", 0.0}, {"mix", 1.0},
};

Recording compressor(const std::string& input, std::map<std::string, double> params, std::vector<Event> events,
                     const std::string& note) {
  vital::MultibandCompressor compressor;
  compressor.setSampleRate(kSampleRate);
  std::vector<std::unique_ptr<vital::Value>> values;
  Run run;
  for (const auto& [name, index] : kCompressorInputs) {
    values.push_back(std::make_unique<vital::Value>(0.0f));
    compressor.plug(values.back().get(), index);
    run.values[name] = values.back().get();
  }
  run.params = kCompressorDefaults;
  for (const auto& [name, value] : params) run.params.at(name) = value;
  run.events = std::move(events);
  run.input = input;
  run.note = note;
  run.sources = {"src/synthesis/effects/compressor.h", "src/synthesis/effects/compressor.cpp",
                 "src/synthesis/filters/linkwitz_riley_filter.h", "src/synthesis/filters/linkwitz_riley_filter.cpp"};
  auto output = drive(compressor, vital::MultibandCompressor::kAudio, run, {{0, 0}, {0, 1}});
  return {run, output};
}

Recording distortion(const std::string& input, double type, double drive_db, std::vector<Event> events,
                     const std::string& note) {
  vital::Distortion distortion;
  distortion.setSampleRate(kSampleRate);
  vital::Value type_value(0.0f), drive_value(0.0f);  // audio rate: Vital reads the drive per sample
  distortion.plug(&type_value, vital::Distortion::kType);
  distortion.plug(&drive_value, vital::Distortion::kDrive);
  Run run;
  run.values = {{"type", &type_value}, {"drive", &drive_value}};
  run.params = {{"type", type}, {"drive", drive_db}};
  run.events = std::move(events);
  run.input = input;
  run.note = note;
  run.sources = {"src/synthesis/effects/distortion.h", "src/synthesis/effects/distortion.cpp"};
  auto output = drive(distortion, vital::Distortion::kAudio, run, {{0, 0}, {0, 1}});
  return {run, output};
}

}  // namespace

ORACLE_CASE("filters/linkwitz_riley_filter", "impulse_120") {
  return linkwitzRiley(120.0f, "impulse", "impulse responses at the compressor's low crossover, 120 Hz");
}
ORACLE_CASE("filters/linkwitz_riley_filter", "impulse_2500") {
  return linkwitzRiley(2500.0f, "impulse", "impulse responses at the compressor's high crossover, 2500 Hz");
}
ORACLE_CASE("filters/linkwitz_riley_filter", "sweep_1000") {
  return linkwitzRiley(1000.0f, "sweep", "a 20 Hz to 20 kHz sweep split at 1 kHz");
}
ORACLE_CASE("filters/linkwitz_riley_filter", "noise_120") {
  return linkwitzRiley(120.0f, "noise", "noise split at 120 Hz");
}

ORACLE_CASE("effects/compressor", "multiband_noise") {
  return compressor("noise", {}, {}, "Vital's default settings on noise: three bands, each compressed and lifted");
}
ORACLE_CASE("effects/compressor", "multiband_sweep") {
  return compressor("sweep", {}, {}, "Vital's default settings on a 20 Hz to 20 kHz sweep: the sweep crosses 120 Hz and 2500 Hz");
}
ORACLE_CASE("effects/compressor", "multiband_impulse") {
  return compressor("impulse", {}, {}, "Vital's default settings on an impulse: the lower thresholds lift the decaying tails by up to 32 times");
}
ORACLE_CASE("effects/compressor", "low_band_sweep") {
  return compressor("sweep", {{"enabledBands", 1}, {"lowGain", 0}, {"bandGain", 6}}, {},
                    "low band: one split at 120 Hz, low settings below, band settings above");
}
ORACLE_CASE("effects/compressor", "high_band_sweep") {
  return compressor("sweep", {{"enabledBands", 2}, {"bandGain", 0}, {"highGain", 6}}, {},
                    "high band: one split at 2500 Hz, band settings below, high settings above");
}
ORACLE_CASE("effects/compressor", "single_band_step") {
  return compressor("step", {{"enabledBands", 3}, {"bandUpperThreshold", -20}, {"bandUpperRatio", 1}, {"bandGain", 0}},
                    {{1024, "bandUpperThreshold", -12}, {2048, "attack", 1}, {2048, "bandUpperThreshold", -30},
                     {3072, "release", 0}, {3072, "bandUpperThreshold", 0}},
                    "single band limiter on a 0.5 step: attack from silence, then threshold steps with other attack and release");
}
ORACLE_CASE("effects/compressor", "single_band_lower") {
  return compressor("sine", {{"enabledBands", 3}, {"bandUpperThreshold", 12}, {"bandLowerThreshold", 0},
                             {"bandLowerRatio", -1}, {"bandGain", 0}},
                    {{2048, "bandLowerRatio", 1}, {3072, "bandLowerRatio", 0.3}, {3072, "bandLowerThreshold", -3}},
                    "single band below the lower threshold: expansion (ratio -1), then upward compression (1, 0.3)");
}
ORACLE_CASE("effects/compressor", "events_noise") {
  return compressor("noise", {{"attack", 0}, {"release", 1}},
                    {{1024, "attack", 1}, {1024, "release", 0}, {1536, "mix", 0.3}, {1536, "lowGain", 0},
                     {2048, "bandGain", -12}, {2048, "highGain", 3}, {2560, "enabledBands", 2}, {3072, "enabledBands", 3},
                     {3072, "mix", 1}, {3584, "enabledBands", 1}},
                    "parameter changes on noise: attack and release, mix and gain ramps, and band layouts that reset the state");
}

ORACLE_CASE("effects/distortion", "soft_clip_sine") {
  return distortion("sine", 0, 12, {{2048, "drive", -6}}, "soft clip of a 0.5 sine at 12 dB drive, then -6 dB from frame 2048");
}
ORACLE_CASE("effects/distortion", "hard_clip_sine") {
  return distortion("sine", 1, 12, {{2048, "drive", 3}}, "hard clip of a 0.5 sine at 12 dB drive, then 3 dB from frame 2048");
}
ORACLE_CASE("effects/distortion", "linear_fold_sweep") {
  return distortion("sweep", 2, 18, {{2048, "drive", 6}}, "linear fold of a sweep at 18 dB drive (folds about four times), then 6 dB");
}
ORACLE_CASE("effects/distortion", "sin_fold_sweep") {
  return distortion("sweep", 3, 18, {{2048, "drive", 24}}, "sine fold of a sweep at 18 dB drive, then 24 dB");
}
ORACLE_CASE("effects/distortion", "bit_crush_noise") {
  return distortion("noise", 4, 0, {{1024, "drive", 20}, {2048, "drive", -20}, {3072, "drive", 30}},
                    "bit crush of noise: steps 0.25 (0 dB), 0.69 (20 dB), 0.028 (-20 dB) and 1 (30 dB)");
}
ORACLE_CASE("effects/distortion", "down_sample_sweep") {
  return distortion("sweep", 5, 0, {{1024, "drive", 12}, {2048, "drive", -30}, {3072, "drive", 24}},
                    "down sample of a sweep: periods of 2.2, 6.0, 0.54 and 53.9 sample pairs");
}
ORACLE_CASE("effects/distortion", "types_noise") {
  return distortion("noise", 0, 6,
                    {{512, "type", 1}, {1024, "type", 2}, {1536, "type", 3}, {2048, "type", 4}, {2560, "type", 5},
                     {3072, "type", 0}, {3584, "type", 5}},
                    "every type in turn on noise at 6 dB drive; the second down sample starts from a cleared hold");
}
