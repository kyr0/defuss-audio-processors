// Oracle cases of the Linkwitz-Riley crossover (filters group) and of the compressor and distortion (effects group).
// Parameter names and units are the ports' (src/filters/linkwitz_riley_filter.ts, src/effects/compressor.ts,
// src/effects/distortion.ts); the values are what Vital's processors receive.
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
