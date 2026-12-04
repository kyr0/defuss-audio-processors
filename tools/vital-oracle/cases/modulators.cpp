// Oracle cases of the modulators group. These modules have no audio input and take their triggers on a trigger
// output, so each case runs its own 64-sample block loop. Parameter names and values are the ports' (src/modulators/),
// mapped here onto Vital's inputs; parameter events land on block boundaries. Triggers: the envelope's (gate, kill)
// carry their sample offset within a block, at most one per block as in Vital; the LFOs' and trigger_random's land on
// block boundaries (offset 0), where the ports apply them.
// VERIFIED: tests/modulators/*.test.ts read these recordings; the ports match them bit for bit except the smooth LFO
// shapes (sinf, within 2.5e-7), and make oracle reproduced them byte for byte on 2026-12-04.
#include "../oracle.h"

#include <array>
#include <cmath>
#include <memory>
#include <stdexcept>

#include "envelope.h"
#include "line_generator.h"
#include "operators.h"
#include "random_lfo.h"
#include "synth_constants.h"
#include "synth_lfo.h"
#include "trigger_random.h"

using namespace oracle;

namespace {

const vital::poly_mask kAll = vital::constants::kFullMask;

// Values plugged into a processor's inputs, by the port's parameter name.
struct Inputs {
  std::vector<std::unique_ptr<vital::Value>> owned;
  std::map<std::string, vital::Value*> by_name;
  vital::Value* add(const std::string& name, float value) {
    owned.push_back(std::make_unique<vital::Value>(value));
    if (!name.empty()) by_name[name] = owned.back().get();
    return owned.back().get();
  }
};

void checkBoundary(const Event& e) {
  if (e.frame % kBlock) throw std::runtime_error("event off a block boundary: " + e.param);
}

// ---- envelope: gate/kill triggers at any sample, one per block -------------------------------------------------

Recording envelope(Run run) {
  vital::Envelope env;
  env.setSampleRate(kSampleRate);
  // Inputs for the parameters a case leaves unset: the port's defaults when the cases were recorded. The spec's
  // defaults now follow Vital's (synth_parameters.cpp); the module's test sets any recorded value that differs.
  std::vector<std::tuple<std::string, int, float>> map = {
    {"delay", vital::Envelope::kDelay, 0.0f}, {"attack", vital::Envelope::kAttack, 0.01f},
    {"hold", vital::Envelope::kHold, 0.0f}, {"decay", vital::Envelope::kDecay, 1.0f},
    {"sustain", vital::Envelope::kSustain, 1.0f}, {"release", vital::Envelope::kRelease, 0.1f},
    {"attackPower", vital::Envelope::kAttackPower, 0.0f}, {"decayPower", vital::Envelope::kDecayPower, -2.0f},
    {"releasePower", vital::Envelope::kReleasePower, -2.0f}};
  Inputs in;
  for (auto& [name, index, value] : map) env.plug(in.add(name, value), index);
  for (const auto& [name, value] : run.params) in.by_name.at(name)->set((float)value);
  vital::Output trigger(1);
  env.plug(&trigger, vital::Envelope::kTrigger);
  run.input = "";
  run.sources = {"src/synthesis/modulators/envelope.h", "src/synthesis/modulators/envelope.cpp"};
  std::vector<std::vector<float>> out(1, std::vector<float>(run.frames));
  for (int b = 0; b < run.frames; b += kBlock) {
    trigger.clearTrigger();
    int triggers = 0;
    for (const auto& e : run.events) {
      bool is_trigger = e.param == "gate" || e.param == "kill";
      if (is_trigger && e.frame >= b && e.frame < b + kBlock) {
        float code = e.param == "kill" ? vital::kVoiceKill : e.value >= 0.5 ? vital::kVoiceOn : vital::kVoiceOff;
        trigger.trigger(kAll, code, e.frame - b);
        if (++triggers > 1) throw std::runtime_error("Vital carries one trigger per block");
      }
      if (!is_trigger) {
        checkBoundary(e);
        if (e.frame == b) in.by_name.at(e.param)->set((float)e.value);
      }
    }
    env.process(kBlock);
    for (int i = 0; i < kBlock; i++) out[0][b + i] = env.output(vital::Envelope::kValue)->buffer[i][0];
  }
  return {run, out};
}

Run make(std::map<std::string, double> params, std::vector<Event> events, const std::string& note, int frames = kFrames) {
  Run run;
  run.params = std::move(params);
  run.events = std::move(events);
  run.note = note;
  run.frames = frames;
  return run;
}

// ---- synth_lfo: a TempoChooser in front of SynthLfo, as createTempoSyncSwitch wires it ---------------------------

struct Custom {
  int count = 2, index = 0, smooth = 0;
  bool changed = false;
  float x[LineGenerator::kMaxPoints] = {0.0f, 1.0f}, y[LineGenerator::kMaxPoints] = {1.0f, 0.0f};
  float power[LineGenerator::kMaxPoints] = {};
};

// Shapes in the port's order (src/modulators/synth_lfo.ts), the last one custom.
void loadShape(LineGenerator& line, int shape, const Custom& custom) {
  switch (shape) {
    case 0: line.initLinear(); break;
    case 1: line.initTriangle(); break;
    case 2: line.initSquare(); break;
    case 3: line.initSin(); break;
    case 4: line.initSawUp(); break;
    case 5: line.initSawDown(); break;
    default:
      line.setNumPoints(custom.count);
      for (int i = 0; i < custom.count; i++) {
        line.setPoint(i, {custom.x[i], custom.y[i]});
        line.setPower(i, custom.power[i]);
      }
      line.setSmooth(custom.smooth);  // renders
  }
}

Recording synthLfo(Run run) {
  LineGenerator line;
  line.setLoop(false);
  vital::TempoChooser chooser;
  vital::SynthLfo lfo(&line);
  chooser.setSampleRate(kSampleRate);
  lfo.setSampleRate(kSampleRate);
  Inputs in;
  chooser.plug(in.add("frequency", 2.0f), vital::TempoChooser::kFrequency);
  chooser.plug(in.add("tempo", 8.0f), vital::TempoChooser::kTempoIndex);
  vital::Value* bps = in.add("", 120.0f / 60.0f);
  chooser.plug(bps, vital::TempoChooser::kBeatsPerSecond);
  chooser.plug(in.add("sync", 0.0f), vital::TempoChooser::kSync);
  chooser.plug(in.add("note", 60.0f), vital::TempoChooser::kMidi);
  chooser.plug(in.add("", 0.0f), vital::TempoChooser::kKeytrackTranspose);
  chooser.plug(in.add("", 0.0f), vital::TempoChooser::kKeytrackTune);
  lfo.plug(chooser.output(), vital::SynthLfo::kFrequency);
  lfo.plug(in.add("mode", 0.0f), vital::SynthLfo::kSyncType);
  lfo.plug(in.add("phase", 0.0f), vital::SynthLfo::kPhase);
  lfo.plug(in.add("stereo", 0.0f), vital::SynthLfo::kStereoPhase);
  lfo.plug(in.add("fade", 0.0f), vital::SynthLfo::kFade);
  lfo.plug(in.add("delay", 0.0f), vital::SynthLfo::kDelay);
  lfo.plug(in.add("smoothMode", 0.0f), vital::SynthLfo::kSmoothMode);
  lfo.plug(in.add("smoothTime", 0.0f), vital::SynthLfo::kSmoothTime);
  lfo.plug(in.add("", 1.0f), vital::SynthLfo::kAmplitude);
  lfo.plug(in.add("", 0.0f), vital::SynthLfo::kNoteCount);
  vital::Output trigger(1);
  lfo.plug(&trigger, vital::SynthLfo::kNoteTrigger);

  int shape = 1, loaded = -1;
  Custom custom;
  auto set = [&](const std::string& name, double value) {
    float v = (float)value;
    if (name == "bpm") bps->set(v / 60.0f);
    else if (name == "shape") shape = (int)std::lround(value);
    else if (name == "customPoints") custom.count = (int)std::lround(value), custom.changed = true;
    else if (name == "customIndex") custom.index = (int)std::lround(value);
    else if (name == "customX") custom.x[custom.index] = v, custom.changed = true;
    else if (name == "customY") custom.y[custom.index] = 1.0f - v, custom.changed = true;
    else if (name == "customPower") custom.power[custom.index] = v, custom.changed = true;
    else if (name == "customSmooth") custom.smooth = value >= 0.5, custom.changed = true;
    else if (name == "gate") trigger.trigger(kAll, value >= 0.5 ? vital::kVoiceOn : vital::kVoiceOff, 0);
    else in.by_name.at(name)->set(v);
  };
  for (const auto& [name, value] : run.params) set(name, value);
  run.input = "";
  run.sources = {"src/synthesis/modulators/synth_lfo.h", "src/synthesis/modulators/synth_lfo.cpp",
                 "src/common/line_generator.h", "src/common/line_generator.cpp",
                 "src/synthesis/framework/operators.cpp"};
  run.note += "; outputs: left, right";
  std::vector<std::vector<float>> out(2, std::vector<float>(run.frames));
  for (int b = 0; b < run.frames; b += kBlock) {
    if (b) trigger.clearTrigger();  // a gate among the initial params triggers the first block
    for (const auto& e : run.events) {
      checkBoundary(e);
      if (e.frame == b) set(e.param, e.value);
    }
    if (shape != loaded || (shape == 6 && custom.changed)) {
      loadShape(line, shape, custom);
      loaded = shape;
      custom.changed = false;
    }
    lfo.correctToTime(b / (double)kSampleRate);
    chooser.process(kBlock);
    lfo.process(kBlock);
    for (int c = 0; c < 2; c++)
      for (int i = 0; i < kBlock; i++) out[c][b + i] = lfo.output(vital::SynthLfo::kValue)->buffer[i][c];
  }
  return {run, out};
}

// ---- random_lfo: a TempoChooser in front of RandomLfo -----------------------------------------------------------

Recording randomLfo(Run run) {
  vital::utils::RandomGenerator::next_seed_ = run.params.count("seed") ? (int)run.params.at("seed") : 0;
  vital::RandomLfo lfo;
  vital::TempoChooser chooser;
  chooser.setSampleRate(kSampleRate);
  lfo.setSampleRate(kSampleRate);
  Inputs in;
  chooser.plug(in.add("frequency", 1.0f), vital::TempoChooser::kFrequency);
  chooser.plug(in.add("tempo", 8.0f), vital::TempoChooser::kTempoIndex);
  vital::Value* bps = in.add("", 120.0f / 60.0f);
  chooser.plug(bps, vital::TempoChooser::kBeatsPerSecond);
  chooser.plug(in.add("sync", 0.0f), vital::TempoChooser::kSync);
  chooser.plug(in.add("note", 60.0f), vital::TempoChooser::kMidi);
  chooser.plug(in.add("", 0.0f), vital::TempoChooser::kKeytrackTranspose);
  chooser.plug(in.add("", 0.0f), vital::TempoChooser::kKeytrackTune);
  lfo.plug(chooser.output(), vital::RandomLfo::kFrequency);
  lfo.plug(in.add("", 1.0f), vital::RandomLfo::kAmplitude);
  lfo.plug(in.add("style", 0.0f), vital::RandomLfo::kStyle);
  lfo.plug(in.add("stereo", 0.0f), vital::RandomLfo::kStereo);
  lfo.plug(in.add("clockSync", 0.0f), vital::RandomLfo::kSync);
  lfo.plug(in.add("", 0.0f), vital::RandomLfo::kRandomType);
  vital::Output reset(1);
  lfo.plug(&reset, vital::RandomLfo::kReset);

  auto set = [&](const std::string& name, double value) {
    if (name == "bpm") bps->set((float)value / 60.0f);
    else if (name == "noteOn") { if (value >= 0.5) reset.trigger(kAll, vital::kVoiceOn, 0); }
    else if (name == "seed") throw std::runtime_error("seed is an initial parameter only");
    else in.by_name.at(name)->set((float)value);
  };
  for (const auto& [name, value] : run.params)
    if (name != "seed") set(name, value);
  run.input = "";
  run.sources = {"src/synthesis/modulators/random_lfo.h", "src/synthesis/modulators/random_lfo.cpp",
                 "src/synthesis/framework/utils.h", "src/synthesis/framework/operators.cpp"};
  run.note += "; outputs: left, right";
  std::vector<std::vector<float>> out(2, std::vector<float>(run.frames));
  for (int b = 0; b < run.frames; b += kBlock) {
    if (b) reset.clearTrigger();
    for (const auto& e : run.events) {
      checkBoundary(e);
      if (e.frame == b) set(e.param, e.value);
    }
    lfo.correctToTime(b / (double)kSampleRate);
    chooser.process(kBlock);
    lfo.process(kBlock);
    for (int c = 0; c < 2; c++)
      for (int i = 0; i < kBlock; i++) out[c][b + i] = lfo.output()->buffer[i][c];
  }
  return {run, out};
}

// ---- trigger_random: one value per block, note-ons on the first voice ------------------------------------------

Recording triggerRandom(Run run) {
  vital::utils::RandomGenerator::next_seed_ = run.params.count("seed") ? (int)run.params.at("seed") : 0;
  vital::TriggerRandom random;
  random.setSampleRate(kSampleRate);
  vital::Output reset(1);
  random.plug(&reset, vital::TriggerRandom::kReset);
  run.input = "";
  run.sources = {"src/synthesis/modulators/trigger_random.h", "src/synthesis/modulators/trigger_random.cpp",
                 "src/synthesis/framework/utils.h"};
  run.note += "; one value per 64-sample block";
  auto noteOn = [&] { reset.trigger(vital::constants::kFirstMask, vital::kVoiceOn, 0); };
  if (run.params.count("noteOn") && run.params.at("noteOn") >= 0.5) noteOn();
  std::vector<std::vector<float>> out(1);
  for (int b = 0; b < run.frames; b += kBlock) {
    if (b) reset.clearTrigger();
    for (const auto& e : run.events) {
      checkBoundary(e);
      if (e.frame != b) continue;
      if (e.param != "noteOn") throw std::runtime_error("trigger_random cases change only noteOn");
      if (e.value >= 0.5) noteOn();
    }
    random.process(kBlock);
    out[0].push_back(random.output()->buffer[0][0]);
  }
  return {run, out};
}

std::vector<Event> every(int from, int to, int step, const std::string& param, double value) {
  std::vector<Event> events;
  for (int f = from; f < to; f += step) events.push_back({f, param, value});
  return events;
}

std::vector<Event> join(std::vector<std::vector<Event>> lists) {
  std::vector<Event> all;
  for (auto& l : lists) all.insert(all.end(), l.begin(), l.end());
  return all;
}

// Events that draw a custom shape at `frame`, as src/modulators/synth_lfo.ts customShape does.
std::vector<Event> shapeEvents(int frame, std::vector<std::array<double, 3>> points, bool smooth) {
  std::vector<Event> e = {{frame, "customPoints", (double)points.size()}};
  for (size_t i = 0; i < points.size(); i++) {
    e.push_back({frame, "customIndex", (double)i});
    e.push_back({frame, "customX", points[i][0]});
    e.push_back({frame, "customY", points[i][1]});
    e.push_back({frame, "customPower", points[i][2]});
  }
  e.push_back({frame, "customSmooth", smooth ? 1.0 : 0.0});
  e.push_back({frame, "shape", 6});
  return e;
}

}  // namespace

// ---- envelope --------------------------------------------------------------------------------------------------

ORACLE_CASE("modulators/envelope", "linear") {
  return envelope(make({{"attack", 0.01}, {"decay", 0.02}, {"sustain", 0.5}, {"release", 0.015},
                        {"decayPower", 0}, {"releasePower", 0}},
                       {{100, "gate", 1}, {2500, "gate", 0}},
                       "linear stages: note-on at 100 (attack 10 ms, decay 20 ms to 0.5), note-off at 2500 (release 15 ms)"));
}
ORACLE_CASE("modulators/envelope", "curves") {
  return envelope(make({{"attack", 0.008}, {"decay", 0.015}, {"sustain", 0.3}, {"release", 0.02},
                        {"attackPower", 3}, {"decayPower", -4}, {"releasePower", 5}},
                       {{0, "gate", 1}, {1500, "gate", 0}, {2777, "gate", 1}, {3300, "gate", 0}},
                       "curved stages (powers 3, -4, 5); a second note at 2777 starts from the release's value"));
}
ORACLE_CASE("modulators/envelope", "dahdsr") {
  return envelope(make({{"delay", 0.006}, {"attack", 0.004}, {"hold", 0.007}, {"decay", 0.01}, {"sustain", 0.6},
                        {"release", 0.012}, {"decayPower", -2}, {"releasePower", -2}},
                       {{37, "gate", 1}, {2001, "gate", 0}, {2600, "gate", 1}, {2650, "gate", 0}, {3400, "gate", 1}},
                       "delay and hold end on block ends; a note-off at 2650 during the delay; a note-on at 3400 "
                       "after the release, whose delay fades from 0"));
}
ORACLE_CASE("modulators/envelope", "retrigger") {
  return envelope(make({{"attack", 0.02}, {"decay", 0.02}, {"sustain", 0.7}, {"release", 0.03}},
                       {{10, "gate", 1}, {450, "gate", 1}, {1300, "gate", 1}, {1700, "gate", 0}, {1950, "gate", 1},
                        {2400, "kill", 1}, {2900, "gate", 1}, {3500, "gate", 0}, {3620, "kill", 1}},
                       "retriggers in the attack (450), decay (1300) and release (1950); kills from the sustain (2400) "
                       "and from the release (3620)"));
}
ORACLE_CASE("modulators/envelope", "changes") {
  return envelope(make({{"attack", 0.03}, {"decay", 0.02}, {"sustain", 0.8}, {"release", 0.04}, {"attackPower", -2}},
                       {{0, "gate", 1}, {512, "attackPower", 4}, {768, "attack", 0.01}, {1920, "sustain", 0.2},
                        {2048, "decayPower", 3}, {2560, "sustain", 0.5}, {2816, "release", 0.01},
                        {3000, "gate", 0}, {3072, "releasePower", -6}},
                       "parameter changes between blocks: attack power and time mid-attack, sustain twice while "
                       "sustaining (each glides over one block), release time and power mid-release"));
}

// ---- synth_lfo -------------------------------------------------------------------------------------------------

ORACLE_CASE("modulators/synth_lfo", "shapes") {
  return synthLfo(make({{"frequency", 60}, {"shape", 0}, {"stereo", 0.25}},
                       {{0, "gate", 1}, {1024, "shape", 1}, {2048, "shape", 2}, {3072, "shape", 4},
                        {3584, "shape", 5}, {3584, "frequency", 150}},
                       "trigger mode at 60 Hz, stereo phase 0.25: linear, triangle (1024), square (2048), saw up "
                       "(3072), saw down at 150 Hz (3584)"));
}
ORACLE_CASE("modulators/synth_lfo", "sin") {
  return synthLfo(make({{"frequency", 40}, {"shape", 3}, {"phase", 0.3}},
                       {{0, "gate", 1}, {2048, "phase", 0.7}},
                       "the sin shape (smooth, sinf) at 40 Hz, phase 0.3, then 0.7 from 2048 (glides over a block)"));
}
ORACLE_CASE("modulators/synth_lfo", "custom") {
  return synthLfo(make({{"frequency", 50}},
                       join({shapeEvents(0, {{0, 0, 3}, {0.25, 1, -2}, {0.6, 0.4, 0}, {0.6, 0.9, 8}, {1, 0, 0}}, false),
                             {{0, "gate", 1}},
                             shapeEvents(2048, {{0, 0.2, 0}, {0.5, 1, 0}, {1, 0.2, 0}}, true)}),
                       "custom shapes at 50 Hz: 5 points with powers 3, -2, 0, 8 and a vertical step; smooth 3 "
                       "points from 2048"));
}
ORACLE_CASE("modulators/synth_lfo", "envelope") {
  return synthLfo(make({{"frequency", 25}, {"mode", 2}, {"phase", 0.2}, {"fade", 0.01}, {"delay", 0.005}},
                       {{0, "gate", 1}, {2560, "gate", 1}},
                       "envelope mode at 25 Hz from phase 0.2 with a 5 ms delay and a 10 ms fade: one pass, then "
                       "holds; retriggered at 2560"));
}
ORACLE_CASE("modulators/synth_lfo", "fade") {
  return synthLfo(make({{"frequency", 80}, {"delay", 0.0045}, {"fade", 0.02}, {"stereo", -0.4}},
                       {{0, "gate", 1}, {2048, "delay", 0.011}, {2048, "fade", 0}, {2048, "gate", 1}},
                       "trigger mode at 80 Hz, stereo phase -0.4: a 4.5 ms delay (ends within a block) and a 20 ms "
                       "fade-in; retriggered at 2048 with an 11 ms delay and no fade"));
}
ORACLE_CASE("modulators/synth_lfo", "sustain") {
  return synthLfo(make({{"frequency", 30}, {"mode", 3}, {"phase", 0.5}, {"shape", 4}},
                       {{0, "gate", 1}, {1536, "gate", 0}, {2560, "gate", 1}, {2560, "phase", 0.25}},
                       "sustain-envelope mode: stops at phase 0.5 while held, plays on after the note-off at 1536; "
                       "a note-on at 2560 with phase 0.25"));
}
ORACLE_CASE("modulators/synth_lfo", "loops") {
  return synthLfo(make({{"frequency", 70}, {"mode", 4}, {"phase", 0.4}, {"shape", 0}},
                       {{0, "gate", 1}, {2048, "mode", 5}, {2048, "gate", 1}, {3072, "gate", 0}},
                       "loop-point mode from phase 0.4 at 70 Hz; loop-hold from 2048 (loops to 0.4 while held), "
                       "released at 3072"));
}
ORACLE_CASE("modulators/synth_lfo", "tempo") {
  return synthLfo(make({{"sync", 1}, {"tempo", 11}, {"bpm", 140}},
                       {{0, "gate", 1}, {1024, "sync", 2}, {2048, "sync", 3}, {2048, "bpm", 97}, {3072, "sync", 4},
                        {3072, "note", 33}},
                       "tempo 1/32 at 140 bpm, dotted from 1024, triplet at 97 bpm from 2048, keytrack note 33 "
                       "(55 Hz) from 3072"));
}
ORACLE_CASE("modulators/synth_lfo", "smooth") {
  return synthLfo(make({{"frequency", 45}, {"shape", 2}, {"smoothMode", 1}, {"smoothTime", 0.002}},
                       {{0, "gate", 1}, {2048, "smoothTime", 0.0005}, {3072, "smoothTime", 0.0009}},
                       "a square at 45 Hz smoothed with 2 ms (half-life 0.4 ms), 0.5 ms (below the 0.2 ms minimum "
                       "half-life: off) from 2048, 0.9 ms from 3072"));
}
ORACLE_CASE("modulators/synth_lfo", "clock") {
  return synthLfo(make({{"frequency", 37}, {"mode", 1}},
                       {{1000 / 64 * 64, "gate", 1}, {2304, "gate", 1}, {2304, "frequency", 53}},
                       "sync mode: free-running from the start; note-ons at 960 and 2304 jump to the clock's phase "
                       "(37 Hz, then 53 Hz)"));
}

// ---- random_lfo ------------------------------------------------------------------------------------------------

ORACLE_CASE("modulators/random_lfo", "perlin") {
  return randomLfo(make({{"frequency", 90}, {"seed", 3}},
                        {{0, "noteOn", 1}, {2048, "noteOn", 1}, {2048, "frequency", 240}},
                        "perlin, mono, 90 Hz then 240 Hz with a note-on at 2048"));
}
ORACLE_CASE("modulators/random_lfo", "hold") {
  return randomLfo(make({{"frequency", 150}, {"style", 1}, {"stereo", 1}, {"seed", 11}},
                        {{0, "noteOn", 1}, {2560, "noteOn", 1}, {3072, "frequency", 700}},
                        "sample and hold, stereo, 150 Hz, note-on at 2560, 700 Hz from 3072 (several values per block)"));
}
ORACLE_CASE("modulators/random_lfo", "sin") {
  return randomLfo(make({{"frequency", 120}, {"style", 2}, {"stereo", 1}, {"seed", 5}},
                        {{0, "noteOn", 1}, {1536, "stereo", 0}, {1536, "noteOn", 1}},
                        "sine interpolation, stereo then mono from a note-on at 1536"));
}
ORACLE_CASE("modulators/random_lfo", "lorenz") {
  return randomLfo(make({{"frequency", 400}, {"style", 3}, {"seed", 7}},
                        {{0, "noteOn", 1}, {2048, "stereo", 1}, {3072, "noteOn", 1}, {3072, "frequency", 900}},
                        "Lorenz attractor, mono, then stereo from 2048 (the channels drift apart), a note-on at 3072 "
                        "with new random starts"));
}
ORACLE_CASE("modulators/random_lfo", "tempo") {
  return randomLfo(make({{"sync", 1}, {"tempo", 12}, {"bpm", 150}, {"style", 1}, {"seed", 2}},
                        {{0, "noteOn", 1}, {2048, "sync", 4}, {2048, "note", 45}, {2048, "style", 0}},
                        "sample and hold at 1/64 notes, 150 bpm; perlin keytracked to note 45 (110 Hz) from 2048"));
}
ORACLE_CASE("modulators/random_lfo", "clock") {
  return randomLfo(make({{"frequency", 160}, {"clockSync", 1}, {"seed", 9}},
                        {{1024, "noteOn", 1}, {2048, "style", 1}, {3072, "style", 3}, {3072, "noteOn", 1}},
                        "clockSync: perlin, sample and hold from 2048, Lorenz from 3072; note-ons change nothing; "
                        "the first block stays 0"));
}

// ---- trigger_random --------------------------------------------------------------------------------------------

ORACLE_CASE("modulators/trigger_random", "seed0") {
  return triggerRandom(make({}, every(0, 65536, 64 * 5, "noteOn", 1),
                            "seed 0: a note-on every 5 blocks for 65536 frames", 65536));
}
ORACLE_CASE("modulators/trigger_random", "seed42") {
  return triggerRandom(make({{"seed", 42}}, join({every(640, 4096, 640, "noteOn", 1), every(4096, 65536, 64, "noteOn", 1)}),
                            "seed 42: 0 until the first note-on at 640, then a note-on every 10 blocks, from 4096 "
                            "every block", 65536));
}
