// Oracle cases of the producers group: Vital's SampleSource playing a recording cut from a shared input signal.
// - The recording is the first `recordingFrames` frames of the case's input, its left channel alone when
//   `recordingChannels` is 1, loaded with Sample::loadSample at `recordingRate`; those three keys sit in `params`
//   next to the port's parameters (src/producers/sample_source.ts) so the test can load the same recording.
// - The output is SampleSource's levelled output, lanes 0 and 1 (left, right) of the first voice.
// - Every case starts with a note-on (kVoiceOn on kReset) at frame 0, as a fresh port instance has one pending;
//   noteOn events are further note-ons. Triggers carry offset 0, so they act on block starts like the port's.
// - The random generator's seed counter is set to 0 first, so SampleSource's generator draws from std::mt19937(0),
//   the port's seed.
// VERIFIED: per make oracle on 2026-12-04 (arm64, Apple clang 21), a rerun rewrites these twelve recordings byte for
// byte, and tests/producers/sample_source.test.ts finds the port equal to every one of them.
#include "../oracle.h"

#include "sample_source.h"
#include "synth_constants.h"
#include "utils.h"

using namespace oracle;

namespace {

struct Take {
  std::string signal;
  int frames, channels, rate;
};

Recording play(const Take& take, std::map<std::string, double> params, std::vector<Event> events,
               const std::string& note) {
  Run run;
  run.input = take.signal;
  run.params = std::move(params);
  run.events = std::move(events);
  run.note = note;
  run.sources = {"src/synthesis/producers/sample_source.h", "src/synthesis/producers/sample_source.cpp",
                 "src/synthesis/framework/utils.h"};

  vital::utils::RandomGenerator::next_seed_ = 0;
  vital::SampleSource source;
  source.setSampleRate(kSampleRate);
  const Channels& in = signal(take.signal);
  if (take.channels == 2) source.getSample()->loadSample(in.left.data(), in.right.data(), take.frames, take.rate);
  else source.getSample()->loadSample(in.left.data(), take.frames, take.rate);

  std::map<std::string, int> index = {
    {"transpose", vital::SampleSource::kTranspose}, {"tune", vital::SampleSource::kTune},
    {"level", vital::SampleSource::kLevel}, {"pan", vital::SampleSource::kPan},
    {"loop", vital::SampleSource::kLoop}, {"bounce", vital::SampleSource::kBounce},
    {"randomStart", vital::SampleSource::kRandomPhase}};
  // Inputs for the parameters a case leaves unset: the port's defaults when the cases were recorded. The spec's
  // defaults now follow Vital's (synth_parameters.cpp); the module's test sets any recorded value that differs.
  std::map<std::string, double> defaults = {{"transpose", 0}, {"tune", 0}, {"level", 1}, {"pan", 0},
                                            {"loop", 0}, {"bounce", 0}, {"randomStart", 0}};
  std::vector<std::unique_ptr<vital::Value>> values;
  for (const auto& [name, i] : index) {
    values.push_back(std::make_unique<vital::Value>(0.0f));
    source.plug(values.back().get(), i);
    run.values[name] = values.back().get();
    run.values[name]->set((float)(run.params.count(name) ? run.params.at(name) : defaults.at(name)));
  }
  vital::Output reset(1);
  source.plug(&reset, vital::SampleSource::kReset);

  std::vector<std::vector<float>> out(2, std::vector<float>(run.frames));
  for (int b = 0; b < run.frames; b += kBlock) {
    reset.clearTrigger();
    if (b == 0) reset.trigger(vital::constants::kFullMask, vital::kVoiceOn, 0);
    for (const auto& e : run.events) {
      if (e.frame % kBlock) throw std::runtime_error("event off a block boundary: " + e.param);
      if (e.frame != b) continue;
      if (e.param == "noteOn") reset.trigger(vital::constants::kFullMask, vital::kVoiceOn, 0);
      else run.values.at(e.param)->set((float)e.value);
    }
    source.process(kBlock);
    const vital::poly_float* y = source.output(vital::SampleSource::kLevelled)->buffer;
    for (int i = 0; i < kBlock; i++) {
      out[0][b + i] = y[i][0];
      out[1][b + i] = y[i][1];
    }
  }
  run.params["recordingFrames"] = take.frames;
  run.params["recordingChannels"] = take.channels;
  run.params["recordingRate"] = take.rate;
  return {run, out};
}

}  // namespace

ORACLE_CASE("producers/sample_source", "unity_stereo") {
  return play({"noise", 3000, 2, 48000}, {}, {},
              "a stereo noise recording at its own rate and pitch: each output sample is a recorded one 3 samples late "
              "times the center pan gain; after the end the third-to-last value holds");
}
ORACLE_CASE("producers/sample_source", "transpose_up") {
  return play({"sweep", 4096, 1, 48000}, {{"transpose", 19}, {"tune", 0.25}}, {},
              "the sweep, mono, 19.25 semitones up: a step of 6.08, read from the copy halved once (octave 2) at 1.52 "
              "of its samples, which filters the sweep above about 12 kHz and folds back 7.9 to 12 kHz; it ends at "
              "frame 1347 and holds");
}
ORACLE_CASE("producers/sample_source", "transpose_down") {
  return play({"noise", 2000, 1, 48000}, {{"transpose", -17}, {"tune", -0.5}}, {},
              "mono noise 17.5 semitones down: a step of 0.73, read from the 2x copy (octave 0)");
}
ORACLE_CASE("producers/sample_source", "resample_44k") {
  return play({"sweep", 4096, 1, 44100}, {}, {},
              "the sweep as a 44.1 kHz recording played at 48 kHz: a step of 1.84 from the 2x copy, so it plays "
              "8.8% longer at the recorded pitch");
}
ORACLE_CASE("producers/sample_source", "resample_96k") {
  return play({"noise", 4096, 2, 96000}, {{"pan", 0.25}}, {},
              "stereo noise as a 96 kHz recording played at 48 kHz: a step of 4, read from the copy halved once; it "
              "ends at frame 2048; pan 0.25");
}
ORACLE_CASE("producers/sample_source", "loop") {
  return play({"sine", 500, 1, 48000}, {{"loop", 1}, {"transpose", -7}}, {},
              "500 frames of the 440 Hz sine looped, 7 semitones down: the 2x copy, whose loop copy keeps Vital's zero "
              "padding, so each loop point dips");
}
ORACLE_CASE("producers/sample_source", "loop_octaves") {
  return play({"noise", 700, 2, 48000}, {{"loop", 1}, {"transpose", 30}}, {},
              "700 frames of stereo noise looped 30 semitones up: a step of 11.3 from the loop copy halved twice "
              "(octave 3), whose leading padding Vital takes from the middle of the next larger copy");
}
ORACLE_CASE("producers/sample_source", "bounce") {
  return play({"sweep", 1500, 1, 48000}, {{"loop", 1}, {"bounce", 1}, {"transpose", 2}}, {},
              "1500 frames of the sweep, 2 semitones up, bouncing: forward, backward, forward, ...");
}
ORACLE_CASE("producers/sample_source", "bounce_once") {
  return play({"noise", 1000, 2, 48000}, {{"bounce", 1}}, {},
              "1000 frames of stereo noise with bounce and no loop: forward, backward, then silence");
}
ORACLE_CASE("producers/sample_source", "random_start") {
  return play({"noise", 3000, 2, 48000}, {{"loop", 1}, {"randomStart", 1}},
              {{1024, "noteOn", 1}, {2048, "noteOn", 1}, {3072, "noteOn", 1}},
              "random start positions from std::mt19937(0), two draws per block: note-ons at frames 0, 1024, 2048 and "
              "3072 jump into a looped stereo noise recording");
}
ORACLE_CASE("producers/sample_source", "pan_level") {
  return play({"noise", 4096, 1, 48000}, {{"pan", -0.5}, {"level", 0.8}},
              {{1024, "pan", 1}, {2048, "level", 1.3}, {3072, "pan", -1}, {3584, "level", 0}},
              "mono noise with pan -0.5 and level 0.8 (gain 0.64); the pan gains glide across the block after each "
              "change to 1 (1024) and -1 (3072), the level steps to 1.3 (2048) and 0 (3584)");
}
ORACLE_CASE("producers/sample_source", "pitch_events") {
  return play({"sweep", 4096, 1, 48000}, {{"loop", 1}},
              {{640, "transpose", 7}, {1280, "transpose", -5}, {1920, "tune", 0.5}, {2560, "noteOn", 1},
               {3200, "transpose", 24}},
              "the looped sweep with transpose changes at 640, 1280, 1920 (tune) and 3200: the step glides across "
              "the block after each change, the copy changes with it; a note-on at 2560 restarts without a glide");
}
