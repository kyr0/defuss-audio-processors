// Oracle cases of the filters group's synth filter models: Vital's DigitalSvf, SallenKeyFilter, LadderFilter,
// DiodeFilter, DirtyFilter and FormantFilter. Each case drives one model in 64-sample blocks through SynthFilter's
// inputs, with a voice reset (a kVoiceOn trigger on kReset, as on a note-on) before frame 0 and before every "reset"
// event, and parameter changes on block boundaries. Parameters are recorded under the ports' names and units
// (src/filters/<module>.ts), so a test passes them unchanged:
// - cutoff is in Hz. A case names a MIDI note; the recording holds Vital's own midiNoteToFrequency of it, so the port,
//   which computes the frequency ratio as Hz / sample rate, gets Vital's float ratio bit for bit.
// - drive is in dB (Vital's kDriveGain), resonance 0 to 1, blend Vital's pass blend 0 to 2, style Vital's style index,
//   gain in dB; the formant filter's x, y, transpose (semitones), resonance and spread are Vital's own units.
// The output is lanes 0 and 1 (left and right) of the model's output.
// VERIFIED: tests/filters/{svf,sallen_key,ladder,diode,dirty,formant}_filter.test.ts read these recordings; with
// Vital's coefficient tables written into test builds, all six ports equal them bit for bit.
#include "../oracle.h"

#include <memory>
#include <set>
#include <stdexcept>

#include "digital_svf.h"
#include "diode_filter.h"
#include "dirty_filter.h"
#include "formant_filter.h"
#include "ladder_filter.h"
#include "sallen_key_filter.h"
#include "synth_constants.h"

using namespace oracle;
using vital::poly_float;
using vital::SynthFilter;

namespace {

const vital::poly_mask kAll = vital::constants::kFullMask;

// Hz recorded for a MIDI note -> the note, so the driver can feed Vital the note behind a recorded Hz value.
std::map<double, float>& midiOfHz() {
  static std::map<double, float> m;
  return m;
}

double hz(float midi) {
  float f = vital::utils::midiNoteToFrequency(midi);
  midiOfHz()[(double)f] = midi;
  return (double)f;
}

const std::map<std::string, int> kModelInputs = {
    {"cutoff", SynthFilter::kMidiCutoff}, {"resonance", SynthFilter::kResonance}, {"drive", SynthFilter::kDriveGain},
    {"blend", SynthFilter::kPassBlend},   {"style", SynthFilter::kStyle},         {"gain", SynthFilter::kGain}};

const std::map<std::string, int> kFormantInputs = {
    {"x", SynthFilter::kInterpolateX},    {"y", SynthFilter::kInterpolateY}, {"transpose", SynthFilter::kTranspose},
    {"resonance", SynthFilter::kResonance}, {"spread", SynthFilter::kSpread}};

// Plugs one Value per parameter of the case (control-rate where `control_rate` names it; inputs without a parameter
// stay unplugged, which reads 0), a reset trigger and the audio input, then runs the blocks. `p` must already be set up
// (init, sample rate).
Recording record(vital::Processor& p, const std::map<std::string, int>& inputs, const std::set<std::string>& control_rate,
                 Run run) {
  std::vector<std::unique_ptr<vital::Value>> values;
  for (const auto& [name, value] : run.params) {
    if (!inputs.count(name)) throw std::runtime_error("no input for param " + name);
    if (control_rate.count(name)) values.push_back(std::unique_ptr<vital::Value>(new vital::cr::Value(0.0f)));
    else values.push_back(std::make_unique<vital::Value>(0.0f));
    p.plug(values.back().get(), inputs.at(name));
    run.values[name] = values.back().get();
  }
  auto set = [&](const std::string& name, double value) {
    run.values.at(name)->set(name == "cutoff" ? midiOfHz().at(value) : (float)value);
  };
  for (const auto& [name, value] : run.params) set(name, value);
  vital::Output audio(vital::kMaxBufferSize), reset(1);
  p.plug(&audio, SynthFilter::kAudio);
  p.plug(&reset, SynthFilter::kReset);
  const Channels& in = signal(run.input);
  std::vector<std::vector<float>> out(2, std::vector<float>(run.frames));
  for (int b = 0; b < run.frames; b += kBlock) {
    reset.clearTrigger();
    if (b == 0) reset.trigger(kAll, vital::kVoiceOn, 0);
    for (const auto& e : run.events) {
      if (e.frame % kBlock) throw std::runtime_error("event off a block boundary: " + e.param);
      if (e.frame != b) continue;
      if (e.param == "reset") reset.trigger(kAll, vital::kVoiceOn, 0);
      else set(e.param, e.value);
    }
    for (int i = 0; i < kBlock; i++) {
      float l = b + i < kFrames ? in.left[b + i] : 0.0f, r = b + i < kFrames ? in.right[b + i] : 0.0f;
      audio.buffer[i] = poly_float(l, r, l, r);
    }
    p.process(kBlock);
    for (int k = 0; k < 2; k++)
      for (int i = 0; i < kBlock; i++) out[k][b + i] = p.output()->buffer[i][k];
  }
  return {run, out};
}

Run makeRun(const std::string& input, std::map<std::string, double> params, std::vector<Event> events,
            const std::string& note) {
  Run run;
  run.input = input;
  run.params = std::move(params);
  run.events = std::move(events);
  run.note = note;
  return run;
}

const std::string kFilters = "src/synthesis/filters/";
std::vector<std::string> sources(std::vector<std::string> files) {
  std::vector<std::string> s;
  for (const auto& f : files) s.push_back(kFilters + f);
  for (const char* f : {"synth_filter.h", "synth_filter.cpp"}) s.push_back(kFilters + f);
  return s;
}

template <class Model>
Recording model(Run run, std::vector<std::string> files) {
  Model filter;
  filter.setSampleRate(kSampleRate);
  run.sources = sources(std::move(files));
  return record(filter, kModelInputs, {}, std::move(run));
}

Recording svf(Run run) {
  return model<vital::DigitalSvf>(std::move(run), {"digital_svf.h", "digital_svf.cpp"});
}
Recording sallenKey(Run run) {
  return model<vital::SallenKeyFilter>(std::move(run), {"sallen_key_filter.h", "sallen_key_filter.cpp", "one_pole_filter.h"});
}
Recording ladder(Run run) {
  return model<vital::LadderFilter>(std::move(run), {"ladder_filter.h", "ladder_filter.cpp", "one_pole_filter.h"});
}
Recording diode(Run run) {
  return model<vital::DiodeFilter>(std::move(run), {"diode_filter.h", "diode_filter.cpp", "one_pole_filter.h"});
}
Recording dirty(Run run) {
  return model<vital::DirtyFilter>(std::move(run), {"dirty_filter.h", "dirty_filter.cpp", "one_pole_filter.h"});
}

// FormantFilter(style) as Vital's FormantModule plugs it: x, y and transpose audio-rate, resonance and spread
// control-rate (FormantModule::init). Vital fixes the style per instance, so it is a parameter but not an event here.
Recording formant(Run run) {
  for (const auto& e : run.events)
    if (e.param == "style") throw std::runtime_error("formant style is fixed per instance");
  vital::FormantFilter filter((int)run.params.at("style"));
  filter.init();
  filter.setSampleRate(kSampleRate);
  run.sources = sources({"formant_filter.h", "formant_filter.cpp", "formant_manager.h", "formant_manager.cpp",
                         "digital_svf.h", "digital_svf.cpp"});
  run.sources.push_back("src/synthesis/framework/operators.h");
  run.sources.push_back("src/synthesis/framework/operators.cpp");
  double style = run.params.at("style");
  run.params.erase("style");
  Recording r = record(filter, kFormantInputs, {"resonance", "spread"}, std::move(run));
  r.run.params["style"] = style;
  return r;
}

// Style changes at these frames walk a model through its styles in one recording.
std::vector<Event> styleWalk(int styles) {
  std::vector<Event> events;
  for (int s = 1; s < styles; s++) events.push_back({s * kFrames / styles / kBlock * kBlock, "style", (double)s});
  return events;
}

// Parameter changes on block boundaries, then a reset, the same for every model: cutoff steps, a resonance step, a
// drive step and a blend step. `table_note` is a cutoff whose coefficient lookup leans on a table entry where Apple's
// and musl's tanf differ by 1 ULP: MIDI 81.68 reads entry 40 of DigitalSvf's table with weight near 1, MIDI 82.55
// entry 42 of SynthFilter's.
std::vector<Event> modulation(float table_note) {
  return {{640, "cutoff", hz(60)}, {1280, "resonance", 0.95}, {1920, "drive", 18}, {2560, "blend", 1.5},
          {2880, "cutoff", hz(table_note)}, {3200, "cutoff", hz(96)}, {3584, "reset", 0}};
}
constexpr float kSvfTableNote = 81.68f, kSynthTableNote = 82.55f;

}  // namespace

// ---- svf_filter: DigitalSvf ----
ORACLE_CASE("filters/svf_filter", "styles") {
  return svf(makeRun("noise", {{"cutoff", hz(84)}, {"resonance", 0.6}, {"drive", 6}, {"blend", 0.6}, {"style", 0}, {"gain", 0}},
                     styleWalk(6), "noise through styles 0 to 5 (12 dB, 24 dB, notch swap, dual notch band, band peak "
                                   "notch, shelving), about 680 frames each (changes on block boundaries); blend 0.6, gain 0"));
}
ORACLE_CASE("filters/svf_filter", "modulation") {
  return svf(makeRun("noise", {{"cutoff", hz(84)}, {"resonance", 0.5}, {"drive", 0}, {"blend", 0}, {"style", 1}, {"gain", 0}},
                     modulation(kSvfTableNote), "24 dB lowpass on noise: cutoff, resonance, drive and blend steps ramp over their "
                                   "64-sample block; a reset at frame 3584"));
}
ORACLE_CASE("filters/svf_filter", "shelving") {
  return svf(makeRun("noise", {{"cutoff", hz(72)}, {"resonance", 0.3}, {"drive", 0}, {"blend", 0}, {"style", 5}, {"gain", 9}},
                     {{1024, "blend", 1}, {2048, "blend", 2}, {3072, "gain", -12}},
                     "shelving: low shelf +9 dB, bell from frame 1024, high shelf from 2048, -12 dB from 3072"));
}
ORACLE_CASE("filters/svf_filter", "resonance") {
  return svf(makeRun("impulse", {{"cutoff", hz(69)}, {"resonance", 1}, {"drive", 0}, {"blend", 0}, {"style", 0}, {"gain", 0}},
                     {}, "impulse at full resonance (Q 16): a 440 Hz ring"));
}
ORACLE_CASE("filters/svf_filter", "coefficient_table") {
  // Not audio: the x of each entry of DigitalSvf's own 2048-point coefficient table in channel 0, the table's value
  // (computeSvfOnePoleFilterCoefficient, std::tan of float) in channel 1.
  Run run;
  run.input = "";
  run.frames = 2052;
  run.note = "DigitalSvf::computeSvfOnePoleFilterCoefficient at its table's points: x in channel 0, value in channel 1";
  run.sources = sources({"digital_svf.h"});
  std::vector<std::vector<float>> out(2, std::vector<float>(2052));
  for (int i = 0; i < 2052; i++) {
    out[0][i] = ((float)i - 1.0f) / (2048 - 1.0f);
    out[1][i] = vital::DigitalSvf::computeSvfOnePoleFilterCoefficient(out[0][i]);
  }
  return {run, out};
}

// ---- sallen_key_filter ----
ORACLE_CASE("filters/sallen_key_filter", "styles") {
  return sallenKey(makeRun("noise", {{"cutoff", hz(84)}, {"resonance", 0.6}, {"drive", 6}, {"blend", 0.6}, {"style", 0}},
                           styleWalk(5), "noise through styles 0 to 4 (12 dB, 24 dB, notch swap, dual notch band, band "
                                         "peak notch), about 820 frames each (changes on block boundaries); blend 0.6"));
}
ORACLE_CASE("filters/sallen_key_filter", "modulation") {
  return sallenKey(makeRun("noise", {{"cutoff", hz(84)}, {"resonance", 0.5}, {"drive", 0}, {"blend", 0}, {"style", 1}},
                           modulation(kSynthTableNote), "24 dB lowpass on noise: cutoff, resonance, drive and blend steps; a reset at "
                                         "frame 3584"));
}
ORACLE_CASE("filters/sallen_key_filter", "resonance") {
  return sallenKey(makeRun("impulse", {{"cutoff", hz(69)}, {"resonance", 1}, {"drive", 0}, {"blend", 0}, {"style", 0}},
                           {}, "impulse at full resonance, 12 dB lowpass at 440 Hz"));
}

// ---- ladder_filter ----
ORACLE_CASE("filters/ladder_filter", "styles") {
  return ladder(makeRun("noise", {{"cutoff", hz(84)}, {"resonance", 0.6}, {"drive", 6}, {"blend", 0.6}, {"style", 0}},
                        styleWalk(5), "noise through styles 0 to 4 (12 dB, 24 dB, notch swap, dual notch band, band "
                                      "peak notch), about 820 frames each (changes on block boundaries); blend 0.6"));
}
ORACLE_CASE("filters/ladder_filter", "modulation") {
  return ladder(makeRun("noise", {{"cutoff", hz(84)}, {"resonance", 0.5}, {"drive", 0}, {"blend", 0}, {"style", 0}},
                        modulation(kSynthTableNote), "12 dB lowpass on noise: cutoff, resonance, drive and blend steps; a reset at "
                                      "frame 3584"));
}
ORACLE_CASE("filters/ladder_filter", "resonance") {
  return ladder(makeRun("impulse", {{"cutoff", hz(69)}, {"resonance", 1}, {"drive", 0}, {"blend", 0}, {"style", 0}},
                        {}, "impulse at full resonance, 12 dB lowpass at 440 Hz"));
}

// ---- diode_filter ----
ORACLE_CASE("filters/diode_filter", "styles") {
  return diode(makeRun("noise", {{"cutoff", hz(84)}, {"resonance", 0.6}, {"drive", 6}, {"blend", 0.6}, {"style", 0}},
                       {{1024, "blend", 1.6}, {2048, "style", 1}, {3072, "blend", 0.4}},
                       "noise: style 0 with the highpass faded in by blend 0.6, then 1.6 from frame 1024; style 1 "
                       "from 2048, its highpass cutoff moved by blend 1.6, then 0.4 from 3072"));
}
ORACLE_CASE("filters/diode_filter", "modulation") {
  return diode(makeRun("noise", {{"cutoff", hz(84)}, {"resonance", 0.5}, {"drive", 0}, {"blend", 0}, {"style", 0}},
                       modulation(kSynthTableNote), "noise: cutoff, resonance, drive and blend steps; a reset at frame 3584"));
}
ORACLE_CASE("filters/diode_filter", "resonance") {
  return diode(makeRun("impulse", {{"cutoff", hz(69)}, {"resonance", 1}, {"drive", 0}, {"blend", 0}, {"style", 0}},
                       {}, "impulse at full resonance, cutoff 440 Hz"));
}

// ---- dirty_filter ----
ORACLE_CASE("filters/dirty_filter", "styles") {
  return dirty(makeRun("noise", {{"cutoff", hz(84)}, {"resonance", 0.6}, {"drive", 6}, {"blend", 0.6}, {"style", 0}},
                       styleWalk(5), "noise through styles 0 to 4 (12 dB, 24 dB, notch swap, dual notch band, band "
                                     "peak notch), about 820 frames each (changes on block boundaries); blend 0.6"));
}
ORACLE_CASE("filters/dirty_filter", "modulation") {
  return dirty(makeRun("noise", {{"cutoff", hz(84)}, {"resonance", 0.5}, {"drive", 0}, {"blend", 0}, {"style", 1}},
                       modulation(kSynthTableNote), "24 dB lowpass on noise: cutoff, resonance, drive and blend steps; a reset at "
                                     "frame 3584"));
}
ORACLE_CASE("filters/dirty_filter", "resonance") {
  return dirty(makeRun("impulse", {{"cutoff", hz(69)}, {"resonance", 1}, {"drive", 0}, {"blend", 0}, {"style", 0}},
                       {}, "impulse at full resonance, 12 dB lowpass at 440 Hz"));
}

// ---- formant_filter ----
ORACLE_CASE("filters/formant_filter", "vowels") {
  return formant(makeRun("noise", {{"x", 0}, {"y", 0}, {"transpose", 0}, {"resonance", 0.7}, {"spread", 0}, {"style", 0}},
                         {{1024, "x", 1}, {2048, "y", 1}, {3072, "x", 0.3}, {3072, "y", 0.6}},
                         "style 0 on noise: the corners x, y = 0, 0, then 1, 0, then 1, 1, then 0.3, 0.6 from frame "
                         "3072"));
}
ORACLE_CASE("filters/formant_filter", "style1") {
  return formant(makeRun("noise", {{"x", 0.5}, {"y", 0.25}, {"transpose", -5}, {"resonance", 0.4}, {"spread", 0}, {"style", 1}},
                         {{2048, "transpose", 7}, {2048, "resonance", 1}},
                         "style 1 on noise, transposed -5 semitones, then +7 at full resonance from frame 2048"));
}
ORACLE_CASE("filters/formant_filter", "spread") {
  return formant(makeRun("noise", {{"x", 0.2}, {"y", 0.8}, {"transpose", 0}, {"resonance", 0.8}, {"spread", 0}, {"style", 0}},
                         {{1024, "spread", 0.5}, {2048, "spread", 1}, {2560, "reset", 0}, {3072, "spread", 0.25}},
                         "spread steps glide every formant toward MIDI 80 across their block, per sample; a reset at "
                         "frame 2560"));
}
