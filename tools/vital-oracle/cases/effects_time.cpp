// Oracle cases of Vital's time-based effects and the filter one of them builds on: filters/phaser_filter,
// effects/phaser, effects/delay and effects/reverb. Parameter names and values are the ports' (src/<group>/<module>.ts);
// each case maps them onto Vital's inputs, in Vital's units unless a comment says otherwise.
#include "../oracle.h"

#include <memory>

#include "delay.h"
#include "memory.h"
#include "phaser_filter.h"
#include "reverb.h"
#include "synth_constants.h"

// Vital's Phaser never passes its sample rate on to its PhaserFilter: the filter is an idle processor, which
// ProcessorRouter::setSampleRate skips, so it computes its cutoff for 44,100 Hz at any host rate (VERIFIED with a probe
// on 2026-12-04: Phaser at 48,000 Hz, its filter at 44,100). The port runs the filter at the true rate, and the recorder
// sets the filter's rate through the private member; every other class above keeps its access control.
#define private public
#include "phaser.h"
#undef private

using namespace oracle;

namespace {

// A vital::Value per parameter (audio rate, so a buffer input such as a MIDI cutoff reads it on every sample),
// plugged into `index` or left unplugged for -1; initial values from run.params, else the defaults.
struct Values {
  std::vector<std::unique_ptr<vital::Value>> owned;
  void add(vital::Processor& p, Run& run, const std::string& name, int index, double initial) {
    owned.push_back(std::make_unique<vital::Value>((float)initial));
    if (index >= 0) p.plug(owned.back().get(), index);
    run.values[name] = owned.back().get();
    if (!run.params.count(name)) run.params[name] = initial;
  }
};

const std::vector<std::string> kPhaserFilterSources = {
  "src/synthesis/filters/phaser_filter.h", "src/synthesis/filters/phaser_filter.cpp",
  "src/synthesis/filters/synth_filter.h", "src/synthesis/filters/synth_filter.cpp",
  "src/synthesis/filters/one_pole_filter.h"};

// PhaserFilter with the port's parameters: cutoff (MIDI note, the kMidiCutoff buffer), resonance, drive (dB), blend
// (kPassBlend), style and clean (the constructor flag, applied with setClean before each block).
Recording phaserFilter(Run run) {
  vital::PhaserFilter filter(false);
  filter.setSampleRate(kSampleRate);
  vital::Value reset(0.0f);
  filter.plug(&reset, vital::PhaserFilter::kReset);
  Values v;
  v.add(filter, run, "cutoff", vital::PhaserFilter::kMidiCutoff, 60);
  v.add(filter, run, "resonance", vital::PhaserFilter::kResonance, 0);
  v.add(filter, run, "drive", vital::PhaserFilter::kDriveGain, 0);
  v.add(filter, run, "blend", vital::PhaserFilter::kPassBlend, 1);
  v.add(filter, run, "style", vital::PhaserFilter::kStyle, 0);
  v.add(filter, run, "clean", -1, 0);
  vital::Value* clean = run.values.at("clean");
  run.before = [&](int) { filter.setClean(clean->value() >= 0.5f); };
  run.sources = kPhaserFilterSources;
  return {run, drive(filter, vital::PhaserFilter::kAudio, run, {{0, 0}, {0, 1}})};
}

// Phaser with the port's parameters, all Vital's inputs in Vital's units; the filter runs at the recording's rate (see
// the include of phaser.h above).
Recording phaser(Run run) {
  vital::Phaser phaser;
  Values v;
  v.add(phaser, run, "mix", vital::Phaser::kMix, 1);
  v.add(phaser, run, "rate", vital::Phaser::kRate, 0.5);
  v.add(phaser, run, "feedback", vital::Phaser::kFeedbackGain, 0.5);
  v.add(phaser, run, "center", vital::Phaser::kCenter, 80);
  v.add(phaser, run, "modDepth", vital::Phaser::kModDepth, 24);
  v.add(phaser, run, "phaseOffset", vital::Phaser::kPhaseOffset, 0.33);
  v.add(phaser, run, "blend", vital::Phaser::kBlend, 1);
  phaser.init();
  phaser.setSampleRate(kSampleRate);
  phaser.phaser_filter_->setSampleRate(kSampleRate);
  run.sources = kPhaserFilterSources;
  run.sources.insert(run.sources.begin(), {"src/synthesis/effects/phaser.h", "src/synthesis/effects/phaser.cpp"});
  return {run, drive(phaser, vital::Phaser::kAudio, run, {{vital::Phaser::kAudioOutput, 0}, {vital::Phaser::kAudioOutput, 1}})};
}

// StereoDelay of Vital's delay module, sized for the port's default capacity (4 s, Vital's kMaxDelayTime). The port
// numbers its styles 0 to 6; Vital's codes skip kNumStyles (4), so the recorder maps 4..6 to 5..7 before each block.
constexpr float kDelayCapacity = 4.0f;
Recording delay(Run run) {
  vital::StereoDelay delay((int)(kDelayCapacity * kSampleRate));
  delay.setSampleRate(kSampleRate);
  Values v;
  v.add(delay, run, "wet", vital::StereoDelay::kWet, 0.3);
  v.add(delay, run, "frequency", vital::StereoDelay::kFrequency, 2);
  v.add(delay, run, "frequencyAux", vital::StereoDelay::kFrequencyAux, 2);
  v.add(delay, run, "feedback", vital::StereoDelay::kFeedback, 0.5);
  v.add(delay, run, "damping", vital::StereoDelay::kDamping, 0);
  v.add(delay, run, "style", -1, 0);
  v.add(delay, run, "filterCutoff", vital::StereoDelay::kFilterCutoff, 60);
  v.add(delay, run, "filterSpread", vital::StereoDelay::kFilterSpread, 1);
  vital::Value vital_style(0.0f);
  delay.plug(&vital_style, vital::StereoDelay::kStyle);
  vital::Value* style = run.values.at("style");
  run.before = [&](int) {
    int s = (int)style->value();
    vital_style.set((float)(s < 4 ? s : s + 1));
  };
  run.sources = {"src/synthesis/effects/delay.h", "src/synthesis/effects/delay.cpp", "src/synthesis/lookups/memory.h",
                 "src/synthesis/filters/one_pole_filter.h", "src/synthesis/modules/delay_module.cpp"};
  return {run, drive(delay, vital::StereoDelay::kAudio, run, {{0, 0}, {0, 1}})};
}

Run make(const std::string& input, std::map<std::string, double> params, std::vector<Event> events,
         const std::string& note) {
  Run run;
  run.input = input;
  run.params = std::move(params);
  run.events = std::move(events);
  run.note = note;
  return run;
}

}  // namespace

ORACLE_CASE("filters/phaser_filter", "noise") {
  return phaserFilter(make("noise", {{"cutoff", 72}, {"resonance", 0.6}, {"drive", 12}, {"blend", 1}},
                           {{2048, "cutoff", 48}, {2048, "blend", 0.3}},
                           "clean off (Vital's phaser synth filter, hard-saturated input), 12 dB drive, resonance 0.6, "
                           "three peaks at note 72; from frame 2048 note 48 and blend 0.3"));
}
ORACLE_CASE("filters/phaser_filter", "sweep") {
  return phaserFilter(make("sweep", {{"cutoff", 66}, {"resonance", 0.9}, {"blend", 2}, {"style", 1}, {"clean", 1}},
                           {{1024, "resonance", 0.2}, {2048, "blend", 0}, {3072, "style", 0}, {3072, "clean", 0}},
                           "clean on (tanh on the resonance), negative style, five peaks at note 66; resonance 0.2 from "
                           "frame 1024, blend 0 from 2048, positive style and clean off from 3072"));
}
ORACLE_CASE("filters/phaser_filter", "impulse") {
  return phaserFilter(make("impulse", {{"cutoff", 60}, {"clean", 1}},
                           {}, "clean on, no resonance: the linear 8-stage allpass mix at note 60; the first block "
                               "ramps the tap gains in from 0"));
}

ORACLE_CASE("effects/phaser", "noise") {
  return phaser(make("noise", {{"mix", 1}, {"rate", 12}, {"feedback", 0.7}, {"center", 70}, {"modDepth", 24},
                               {"phaseOffset", 0.25}, {"blend", 1}},
                     {{2048, "rate", 6}, {2048, "blend", 2}, {2048, "modDepth", 12}},
                     "fully wet, one LFO cycle (12 Hz) of three peaks swept +-24 notes around note 70, channels a "
                     "quarter cycle apart; from frame 2048 rate 6 Hz, five peaks, +-12 notes"));
}
ORACLE_CASE("effects/phaser", "sweep") {
  return phaser(make("sweep", {{"mix", 0.6}, {"rate", 0.8}, {"feedback", 0.3}, {"center", 60}, {"modDepth", 36},
                               {"phaseOffset", 0.5}, {"blend", 0}},
                     {{1024, "mix", 1}, {2048, "phaseOffset", 0}, {3072, "center", 90}, {3072, "feedback", 0.9}},
                     "mix 0.6, one peak, slow LFO; fully wet from frame 1024, channels in phase from 2048, note 90 and "
                     "feedback 0.9 from 3072"));
}

ORACLE_CASE("effects/delay", "impulse") {
  Run run = make("impulse", {{"wet", 1}, {"frequency", 100}, {"feedback", 0.7}, {"style", 6}},
                 {}, "unclamped unfiltered, fully wet, feedback 0.7; the frequency glides from Vital's initial 2 Hz "
                     "toward 100 Hz, so the echoes come closer together (the filtered styles would hide this impulse: "
                     "their filter coefficients ramp in from 0 over the first block)");
  run.frames = 8192;
  return delay(run);
}
ORACLE_CASE("effects/delay", "noise") {
  Run run = make("noise", {{"wet", 0.5}, {"frequency", 150}, {"frequencyAux", 230}, {"feedback", -0.6}, {"style", 1}},
                 {{1024, "style", 0}, {2048, "style", 3}, {2048, "filterSpread", 0.2}},
                 "stereo style, 150 and 230 Hz, negative feedback; mono style (both 150 Hz) from frame 1024; mid "
                 "ping-pong with a narrow band from frame 2048");
  run.frames = 8192;
  return delay(run);
}
ORACLE_CASE("effects/delay", "burst") {
  Run run = make("burst", {{"wet", 0.7}, {"frequency", 300}, {"frequencyAux", 200}, {"feedback", 0.5}, {"style", 2}},
                 {{3072, "style", 4}, {3072, "damping", 0.3}},
                 "ping-pong (mono sum into the crossed lines, right feedback forced to 1); clamped dampened with damping "
                 "0.3 from frame 3072");
  run.frames = 8192;
  return delay(run);
}
ORACLE_CASE("effects/delay", "sine") {
  Run run = make("sine", {{"wet", 0.5}, {"frequency", 400}, {"feedback", 0.9}, {"style", 5}},
                 {{2048, "style", 6}, {2048, "feedback", 0.5}, {3072, "wet", 0.2}, {3072, "frequency", 100}},
                 "clamped unfiltered (hardTanh) at feedback 0.9; unclamped unfiltered at 0.5 from frame 2048; wet 0.2 "
                 "and 100 Hz from 3072");
  run.frames = 8192;
  return delay(run);
}
