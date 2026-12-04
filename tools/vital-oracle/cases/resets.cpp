// Oracle cases of resets: what Vital's own reset keeps, recorded where a port's reset differs from it or where no other
// recording covers it. A port's reset clears all audio state (filter and delay memory, through which past input stays
// audible) and keeps the control state Vital keeps (glides, LFO phases); see each port's header.
// - filters/comb_filter reset_period: Vital's CombFilter::reset clears only the newest max_period + 1 samples of its
//   memory, so a longer period after the reset reads input from before it.
// - filters/diode_filter reset_silence: Vital's DiodeFilter::reset leaves the feedback highpass, so the filter keeps
//   sounding on silence after a reset.
// - filters/diode_filter modulation_cleared: the modulation case of filters_models.cpp with the feedback highpass also
//   cleared at the reset, the one deviation of the port's reset.
// - effects/delay, effects/phaser, effects/reverb reset: a hardReset in the middle of noise, while glides and the LFO
//   run on; the reverb's recorder also clears the predelay memory, which the port's reset clears and Vital's leaves.
// VERIFIED: a full `make oracle` on 2026-12-04 wrote these cases and reproduced every other recording byte for byte;
// tests/runtime.test.ts and the filter tests compare the ports with them.
// Parameter names and units are the ports' (src/<group>/<module>.ts). Private members are reached through the access
// override below, only for the classes included under it.
#include "../oracle.h"

#include <memory>
#include <stdexcept>

#include "comb_filter.h"
#include "delay.h"
#include "futils.h"
#include "memory.h"
#include "one_pole_filter.h"
#include "operators.h"
#include "phaser_filter.h"
#include "processor.h"
#include "processor_router.h"
#include "synth_constants.h"
#include "synth_filter.h"

#define private public
#include "diode_filter.h"
#include "phaser.h"
#include "reverb.h"
#undef private

using namespace oracle;
using vital::poly_float;

namespace {

const vital::poly_mask kAll = vital::constants::kFullMask;

// A vital::Value per parameter, plugged into `index` (or left unplugged for -1); initial values from run.params, else
// `initial`.
struct Values {
  std::vector<std::unique_ptr<vital::Value>> owned;
  vital::Value* add(vital::Processor& p, Run& run, const std::string& name, int index, double initial) {
    owned.push_back(std::make_unique<vital::Value>((float)initial));
    if (index >= 0) p.plug(owned.back().get(), index);
    run.values[name] = owned.back().get();
    if (!run.params.count(name)) run.params[name] = initial;
    return owned.back().get();
  }
};

bool resetAt(const Run& run, int block) {
  for (const auto& e : run.events)
    if (e.param == "reset" && e.frame == block) return true;
  return false;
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

// ---- comb_filter: the port's cutoff in Hz becomes Vital's MIDI note through Vital's frequencyToMidiNote. ----
class HzToMidi : public vital::Value {
 public:
  void set(poly_float hz) override { vital::Value::set(vital::utils::frequencyToMidiNote(hz)); }
};

Recording comb(Run run) {
  vital::CombFilter filter(25000);  // CombModule::kMaxFeedbackSamples
  filter.setSampleRate(kSampleRate);
  vital::Value style, resonance, blend, transpose, unplugged;
  HzToMidi cutoff;
  vital::Output reset(1);
  filter.plug(&style, vital::SynthFilter::kStyle);
  filter.plug(&cutoff, vital::SynthFilter::kMidiCutoff);
  filter.plug(&resonance, vital::SynthFilter::kResonance);
  filter.plug(&blend, vital::SynthFilter::kPassBlend);
  filter.plug(&transpose, vital::SynthFilter::kTranspose);
  filter.plug(&reset, vital::SynthFilter::kReset);
  run.values = {{"style", &style}, {"cutoff", &cutoff}, {"resonance", &resonance}, {"blend", &blend},
                {"transpose", &transpose}, {"reset", &unplugged}};
  run.before = [&](int block) {
    reset.clearTrigger();
    if (resetAt(run, block)) reset.trigger(kAll, vital::kVoiceOn, 0);
  };
  run.sources = {"src/synthesis/filters/comb_filter.h", "src/synthesis/filters/comb_filter.cpp",
                 "src/synthesis/filters/synth_filter.h", "src/synthesis/filters/synth_filter.cpp",
                 "src/synthesis/filters/one_pole_filter.h", "src/synthesis/lookups/memory.h"};
  return {run, drive(filter, vital::SynthFilter::kAudio, run, {{0, 0}, {0, 1}})};
}

// ---- diode_filter: driven as filters_models.cpp drives the synth filter models (a voice reset before frame 0 and
// at each "reset" event); `clear_feedback` also clears the feedback highpass at each reset. ----
double hz(float midi) { return (double)vital::utils::midiNoteToFrequency(midi); }

Recording diode(Run run, bool clear_feedback) {
  vital::DiodeFilter filter;
  filter.setSampleRate(kSampleRate);
  std::map<double, float> notes;
  for (float note : {60.0f, 82.55f, 84.0f, 96.0f}) notes[hz(note)] = note;
  const std::map<std::string, int> inputs = {
      {"cutoff", vital::SynthFilter::kMidiCutoff}, {"resonance", vital::SynthFilter::kResonance},
      {"drive", vital::SynthFilter::kDriveGain}, {"blend", vital::SynthFilter::kPassBlend},
      {"style", vital::SynthFilter::kStyle}};
  std::vector<std::unique_ptr<vital::Value>> values;
  for (const auto& [name, index] : inputs) {
    values.push_back(std::make_unique<vital::Value>(0.0f));
    filter.plug(values.back().get(), index);
    run.values[name] = values.back().get();
  }
  auto set = [&](const std::string& name, double value) {
    run.values.at(name)->set(name == "cutoff" ? notes.at(value) : (float)value);
  };
  for (const auto& [name, value] : run.params) set(name, value);
  vital::Output audio(vital::kMaxBufferSize), reset(1);
  filter.plug(&audio, vital::SynthFilter::kAudio);
  filter.plug(&reset, vital::SynthFilter::kReset);
  const Channels& in = signal(run.input);
  std::vector<std::vector<float>> out(2, std::vector<float>(run.frames));
  for (int b = 0; b < run.frames; b += kBlock) {
    reset.clearTrigger();
    if (b == 0) reset.trigger(kAll, vital::kVoiceOn, 0);
    for (const auto& e : run.events) {
      if (e.frame % kBlock) throw std::runtime_error("event off a block boundary: " + e.param);
      if (e.frame != b) continue;
      if (e.param != "reset") {
        set(e.param, e.value);
        continue;
      }
      reset.trigger(kAll, vital::kVoiceOn, 0);
      if (clear_feedback) filter.high_pass_feedback_.reset(kAll);
    }
    for (int i = 0; i < kBlock; i++) {
      float l = b + i < kFrames ? in.left[b + i] : 0.0f, r = b + i < kFrames ? in.right[b + i] : 0.0f;
      audio.buffer[i] = poly_float(l, r, l, r);
    }
    filter.process(kBlock);
    for (int k = 0; k < 2; k++)
      for (int i = 0; i < kBlock; i++) out[k][b + i] = filter.output()->buffer[i][k];
  }
  run.sources = {"src/synthesis/filters/diode_filter.h", "src/synthesis/filters/diode_filter.cpp",
                 "src/synthesis/filters/one_pole_filter.h", "src/synthesis/filters/synth_filter.h",
                 "src/synthesis/filters/synth_filter.cpp"};
  return {run, out};
}

// ---- effects: a "reset" event is the processor's hardReset before the block that starts there. ----
Recording delay(Run run) {
  vital::StereoDelay delay((int)(4.0f * kSampleRate));  // the port's default capacity, 4 s
  delay.setSampleRate(kSampleRate);
  Values v;
  v.add(delay, run, "wet", vital::StereoDelay::kWet, 0.5);
  v.add(delay, run, "frequency", vital::StereoDelay::kFrequency, 2);
  v.add(delay, run, "frequencyAux", vital::StereoDelay::kFrequencyAux, 2);
  v.add(delay, run, "feedback", vital::StereoDelay::kFeedback, 0.5);
  v.add(delay, run, "damping", vital::StereoDelay::kDamping, 0);
  v.add(delay, run, "filterCutoff", vital::StereoDelay::kFilterCutoff, 60);
  v.add(delay, run, "filterSpread", vital::StereoDelay::kFilterSpread, 1);
  v.add(delay, run, "reset", -1, 0);
  run.params.erase("reset");
  vital::Value style(1.0f);  // the port's style 1, stereo: Vital's kStereo (the codes agree below 4)
  delay.plug(&style, vital::StereoDelay::kStyle);
  run.values["style"] = &style;
  run.params["style"] = 1;
  run.before = [&](int block) {
    if (resetAt(run, block)) delay.hardReset();
  };
  run.sources = {"src/synthesis/effects/delay.h", "src/synthesis/effects/delay.cpp", "src/synthesis/lookups/memory.h",
                 "src/synthesis/filters/one_pole_filter.h"};
  return {run, drive(delay, vital::StereoDelay::kAudio, run, {{0, 0}, {0, 1}})};
}

// The phaser's filter runs at the recording's rate, as in effects_time.cpp (Vital leaves it at 44,100 Hz).
Recording phaser(Run run) {
  vital::Phaser phaser;
  Values v;
  v.add(phaser, run, "mix", vital::Phaser::kMix, 1);
  v.add(phaser, run, "rate", vital::Phaser::kRate, 2);
  v.add(phaser, run, "feedback", vital::Phaser::kFeedbackGain, 0.7);
  v.add(phaser, run, "center", vital::Phaser::kCenter, 80);
  v.add(phaser, run, "modDepth", vital::Phaser::kModDepth, 24);
  v.add(phaser, run, "phaseOffset", vital::Phaser::kPhaseOffset, 0.33);
  v.add(phaser, run, "blend", vital::Phaser::kBlend, 1);
  v.add(phaser, run, "reset", -1, 0);
  run.params.erase("reset");
  phaser.init();
  phaser.setSampleRate(kSampleRate);
  phaser.phaser_filter_->setSampleRate(kSampleRate);
  run.before = [&](int block) {
    if (resetAt(run, block)) phaser.hardReset();
  };
  run.sources = {"src/synthesis/effects/phaser.h", "src/synthesis/effects/phaser.cpp",
                 "src/synthesis/filters/phaser_filter.h", "src/synthesis/filters/phaser_filter.cpp",
                 "src/synthesis/filters/synth_filter.h", "src/synthesis/filters/synth_filter.cpp",
                 "src/synthesis/filters/one_pole_filter.h"};
  return {run, drive(phaser, vital::Phaser::kAudio, run,
                     {{vital::Phaser::kAudioOutput, 0}, {vital::Phaser::kAudioOutput, 1}})};
}

Recording reverb(Run run) {
  vital::Reverb reverb;
  reverb.setSampleRate(kSampleRate);
  Values v;
  v.add(reverb, run, "decay", vital::Reverb::kDecayTime, 2);
  v.add(reverb, run, "preLowCutoff", vital::Reverb::kPreLowCutoff, 0);
  v.add(reverb, run, "preHighCutoff", vital::Reverb::kPreHighCutoff, 110);
  v.add(reverb, run, "lowCutoff", vital::Reverb::kLowCutoff, 0);
  v.add(reverb, run, "lowGain", vital::Reverb::kLowGain, 0);
  v.add(reverb, run, "highCutoff", vital::Reverb::kHighCutoff, 90);
  v.add(reverb, run, "highGain", vital::Reverb::kHighGain, -1);
  v.add(reverb, run, "chorusAmount", vital::Reverb::kChorusAmount, 0.25);
  v.add(reverb, run, "chorusFrequency", vital::Reverb::kChorusFrequency, 0.25);
  v.add(reverb, run, "size", vital::Reverb::kSize, 0.5);
  v.add(reverb, run, "delay", vital::Reverb::kDelay, 0.01);
  v.add(reverb, run, "wet", vital::Reverb::kWet, 0.5);
  v.add(reverb, run, "reset", -1, 0);
  run.params.erase("reset");
  run.before = [&](int block) {
    if (!resetAt(run, block)) return;
    reverb.hardReset();
    reverb.memory_->clearAll();  // the predelay memory: the port's reset clears it, Vital's hardReset does not
  };
  run.sources = {"src/synthesis/effects/reverb.h", "src/synthesis/effects/reverb.cpp", "src/synthesis/lookups/memory.h",
                 "src/synthesis/filters/one_pole_filter.h"};
  run.frames = 8192;
  return {run, drive(reverb, vital::Reverb::kAudio, run, {{0, 0}, {0, 1}})};
}

}  // namespace

ORACLE_CASE("filters/comb_filter", "reset_period") {
  return comb(make("burst", {{"style", 0}, {"cutoff", 2000}, {"resonance", 0.98}, {"blend", 1}, {"transpose", 0}},
                   {{1536, "reset", 1}, {2048, "cutoff", 30}},
                   "a 2 kHz comb rings on the burst; a reset at frame 1536 clears the newest 28 samples of the memory, "
                   "and at frame 2048 a 30 Hz cutoff reads 1,600 samples back, into input from before the reset"));
}

ORACLE_CASE("filters/diode_filter", "reset_silence") {
  return diode(make("burst", {{"cutoff", hz(60)}, {"resonance", 0.5}, {"drive", 0}, {"blend", 0}, {"style", 0}},
                    {{1024, "reset", 0}},
                    "the defaults on the burst; a reset at frame 1024, where the burst ends, leaves the feedback "
                    "highpass, so the filter keeps sounding on the silence after it"),
               false);
}

ORACLE_CASE("filters/diode_filter", "modulation_cleared") {
  return diode(make("noise", {{"cutoff", hz(84)}, {"resonance", 0.5}, {"drive", 0}, {"blend", 0}, {"style", 0}},
                    {{640, "cutoff", hz(60)}, {1280, "resonance", 0.95}, {1920, "drive", 18}, {2560, "blend", 1.5},
                     {2880, "cutoff", hz(82.55f)}, {3200, "cutoff", hz(96)}, {3584, "reset", 0}},
                    "the modulation case, with the feedback highpass also cleared at the reset (frame 3584), as the "
                    "port's reset does"),
               true);
}

ORACLE_CASE("effects/delay", "reset") {
  Run run = make("noise", {{"wet", 0.5}, {"frequency", 50}, {"frequencyAux", 70}, {"feedback", 0.6}},
                 {{1024, "frequency", 100}, {2048, "reset", 1}},
                 "stereo delay on noise; the times glide from Vital's initial 2 Hz toward 50 and 70 Hz, the left one "
                 "toward 100 Hz from frame 1024; a hardReset at frame 2048 clears the memory while the glides run on, "
                 "so the echoes of the noise after it come at the glided times; silence from frame 4096");
  run.frames = 8192;
  return delay(std::move(run));
}

ORACLE_CASE("effects/phaser", "reset") {
  return phaser(make("noise", {{"rate", 2}, {"feedback", 0.7}}, {{2048, "reset", 1}},
                     "phaser on noise; a hardReset at frame 2048 clears the filter, the depth and offset jump to their "
                     "parameters, and the LFO runs on"));
}

ORACLE_CASE("effects/reverb", "reset") {
  return reverb(make("noise", {{"delay", 0.01}, {"wet", 0.5}}, {{2048, "reset", 1}},
                     "reverb on noise with a 10 ms predelay; at frame 2048 a hardReset and a cleared predelay memory "
                     "(the port's reset), then noise to frame 4096 and silence to 8192"));
}
