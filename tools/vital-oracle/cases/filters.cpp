// Oracle cases of the filters group. Each case names the Vital files its module comes from.
// VERIFIED: tests/filters/dc_filter.test.ts reads these three dc_filter recordings.
#include "../oracle.h"

#include "dc_filter.h"

using namespace oracle;

static Recording dcFilter(const std::string& input, const std::string& note) {
  vital::DcFilter filter;
  filter.setSampleRate(kSampleRate);
  vital::Value reset(0.0f);
  filter.plug(&reset, vital::DcFilter::kReset);
  Run run;
  run.input = input;
  run.note = note;
  run.sources = {"src/synthesis/filters/dc_filter.h", "src/synthesis/filters/dc_filter.cpp"};
  auto output = drive(filter, vital::DcFilter::kAudio, run, {{0, 0}, {0, 1}});
  return {run, output};
}

ORACLE_CASE("filters/dc_filter", "step") { return dcFilter("step", "a 0.5 step decays with the filter's time constant of one second"); }
ORACLE_CASE("filters/dc_filter", "noise") { return dcFilter("noise", "white noise passes nearly unchanged"); }
ORACLE_CASE("filters/dc_filter", "impulse") { return dcFilter("impulse", "impulse response: 1, then -(1 - c) c^(n-1)"); }
