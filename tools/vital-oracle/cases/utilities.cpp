// Oracle cases of the utilities group. These modules have control-rate outputs (one value per process() call) or
// trigger outputs, which drive() does not capture, so each case runs its own 64-sample block loop:
// - peak_meter and portamento_slope record one value per block (frame b's block in sample b / 64 of the recording);
// - legato_filter records its retriggers as a signal: the trigger's value on the sample of its offset, 0 elsewhere.
// Events land on block boundaries, except triggers, which carry their sample offset as in Vital.
// VERIFIED: a full `make oracle` on 2026-12-04 rewrote these 11 recordings byte for byte; tests/utilities/*.test.ts
// compare the ports with them at tolerance 0.
#include "../oracle.h"

#include "legato_filter.h"
#include "peak_meter.h"
#include "portamento_slope.h"
#include "synth_constants.h"

using namespace oracle;
using vital::poly_float;

namespace {

const vital::poly_mask kAll = vital::constants::kFullMask;

Recording peakMeter(const std::string& input, int frames, const std::string& note) {
  vital::PeakMeter meter;
  vital::Output audio(vital::kMaxBufferSize);
  meter.plug(&audio, 0);
  Run run;
  run.input = input;
  run.frames = frames;
  run.note = note + "; one value per 64-sample block: peak L, peak R, RMS L, RMS R, remembered peak L, remembered peak R";
  run.sources = {"src/synthesis/utilities/peak_meter.h", "src/synthesis/utilities/peak_meter.cpp"};
  const Channels& in = signal(input);
  std::vector<std::vector<float>> out(6);
  for (int b = 0; b < frames; b += kBlock) {
    for (int i = 0; i < kBlock; i++) {
      float l = b + i < kFrames ? in.left[b + i] : 0.0f, r = b + i < kFrames ? in.right[b + i] : 0.0f;
      audio.buffer[i] = poly_float(l, r, l, r);
    }
    meter.process(kBlock);
    poly_float level = meter.output(vital::PeakMeter::kLevel)->buffer[0];
    poly_float memory = meter.output(vital::PeakMeter::kMemoryPeak)->buffer[0];
    for (int k = 0; k < 4; k++) out[k].push_back(level[k]);
    for (int k = 0; k < 2; k++) out[4 + k].push_back(memory[k]);
  }
  return {run, out};
}

// Parameter names are the port's (src/utilities/portamento_slope.ts); noteOn events are kVoiceOn triggers on kReset.
Recording portamento(Run run) {
  vital::PortamentoSlope slope;
  slope.setSampleRate(kSampleRate);
  std::map<std::string, int> index = {
    {"target", vital::PortamentoSlope::kTarget}, {"source", vital::PortamentoSlope::kSource},
    {"force", vital::PortamentoSlope::kPortamentoForce}, {"scale", vital::PortamentoSlope::kPortamentoScale},
    {"time", vital::PortamentoSlope::kRunSeconds}, {"slope", vital::PortamentoSlope::kSlopePower},
    {"notesHeld", vital::PortamentoSlope::kNumNotesPressed}};
  // Inputs for the parameters a case leaves unset: the port's defaults when the cases were recorded. The spec's
  // defaults now follow Vital's (synth_parameters.cpp); the module's test sets any recorded value that differs.
  std::map<std::string, double> defaults = {{"target", 60}, {"source", 60}, {"time", 0}, {"slope", 0},
                                            {"scale", 0}, {"force", 0}, {"notesHeld", 1}};
  std::vector<std::unique_ptr<vital::Value>> values;
  for (const auto& [name, i] : index) {
    values.push_back(std::make_unique<vital::Value>(0.0f));
    slope.plug(values.back().get(), i);
    run.values[name] = values.back().get();
    run.values[name]->set((float)(run.params.count(name) ? run.params.at(name) : defaults.at(name)));
  }
  vital::Output reset(1);
  slope.plug(&reset, vital::PortamentoSlope::kReset);
  run.input = "";
  run.sources = {"src/synthesis/utilities/portamento_slope.h", "src/synthesis/utilities/portamento_slope.cpp"};
  run.note += "; one value per 64-sample block";
  std::vector<std::vector<float>> out(1);
  for (int b = 0; b < run.frames; b += kBlock) {
    reset.clearTrigger();
    for (const auto& e : run.events) {
      if (e.frame % kBlock) throw std::runtime_error("event off a block boundary: " + e.param);
      if (e.frame != b) continue;
      if (e.param == "noteOn") reset.trigger(kAll, vital::kVoiceOn, 0);
      else run.values.at(e.param)->set((float)e.value);
    }
    slope.process(kBlock);
    out[0].push_back(slope.output()->buffer[0][0]);
  }
  return {run, out};
}

Run glide(std::map<std::string, double> params, std::vector<Event> events, const std::string& note) {
  Run run;
  run.params = std::move(params);
  run.events = std::move(events);
  run.note = note;
  return run;
}

// Triggers: (frame, VoiceEvent code), any frame; legato switches: (frame on a block boundary, 0 or 1).
Recording legato(Run run) {
  vital::LegatoFilter filter;
  vital::Value legato_value(0.0f);
  vital::Output trigger(1);
  filter.plug(&legato_value, vital::LegatoFilter::kLegato);
  filter.plug(&trigger, vital::LegatoFilter::kTrigger);
  legato_value.set((float)run.params["legato"]);
  run.input = "";
  run.sources = {"src/synthesis/utilities/legato_filter.h", "src/synthesis/utilities/legato_filter.cpp"};
  run.note += "; the code of each retrigger on its sample, 0 elsewhere";
  std::vector<std::vector<float>> out(1, std::vector<float>(run.frames, 0.0f));
  for (int b = 0; b < run.frames; b += kBlock) {
    trigger.clearTrigger();
    int triggers = 0;
    for (const auto& e : run.events) {
      if (e.param == "legato" && e.frame == b) legato_value.set((float)e.value);
      if (e.param == "trigger" && e.frame >= b && e.frame < b + kBlock) {
        trigger.trigger(kAll, (float)e.value, e.frame - b);
        if (++triggers > 1) throw std::runtime_error("Vital carries one trigger per block");
      }
    }
    filter.process(kBlock);
    const vital::Output* retrigger = filter.output(vital::LegatoFilter::kRetrigger);
    if (retrigger->trigger_mask[0]) out[0][b + (int)retrigger->trigger_offset[0]] = retrigger->trigger_value[0];
  }
  return {run, out};
}

std::vector<Event> triggers(std::vector<std::pair<int, int>> list) {
  std::vector<Event> events;
  for (auto [frame, code] : list) events.push_back({frame, "trigger", (double)code});
  return events;
}

}  // namespace

ORACLE_CASE("utilities/peak_meter", "sine") { return peakMeter("sine", kFrames, "a 0.5 sine at 440 Hz: peak 0.5, RMS rising toward 0.354"); }
ORACLE_CASE("utilities/peak_meter", "noise") { return peakMeter("noise", kFrames, "uniform noise, different per channel"); }
ORACLE_CASE("utilities/peak_meter", "impulse") { return peakMeter("impulse", kFrames, "an impulse: peak 1, then the decays"); }
ORACLE_CASE("utilities/peak_meter", "burst") {
  // 65,536 frames: the 1,024-frame noise burst, then silence long enough for the 50,000-sample hold to expire.
  return peakMeter("burst", 65536, "noise for 1,024 frames, then silence until frame 65,536");
}

ORACLE_CASE("utilities/portamento_slope", "linear") {
  return portamento(glide({{"source", 48}, {"target", 60}, {"time", 0.05}, {"force", 1}},
                          {{0, "noteOn", 1}, {3072, "source", 60}, {3072, "target", 55}, {3072, "noteOn", 1}},
                          "force on: glide 48 -> 60 in 50 ms from frame 0, then 60 -> 55 from frame 3072"));
}
ORACLE_CASE("utilities/portamento_slope", "curves") {
  return portamento(glide({{"source", 40}, {"target", 70}, {"time", 0.03}, {"force", 1}, {"slope", 4}},
                          {{0, "noteOn", 1}, {2048, "slope", -4}, {2048, "source", 70}, {2048, "target", 40}, {2048, "noteOn", 1}},
                          "slope 4 (fast start) from 40 to 70, then slope -4 back from frame 2048; 30 ms each"));
}
ORACLE_CASE("utilities/portamento_slope", "scale") {
  return portamento(glide({{"source", 36}, {"target", 60}, {"time", 0.02}, {"force", 1}, {"scale", 1}},
                          {{0, "noteOn", 1}, {2048, "source", 60}, {2048, "target", 66}, {2048, "noteOn", 1}},
                          "scale on: 20 ms per octave, two octaves from frame 0, half an octave from frame 2048"));
}
ORACLE_CASE("utilities/portamento_slope", "legato") {
  return portamento(glide({{"source", 50}, {"target", 62}, {"time", 0.02}},
                          {{0, "noteOn", 1},
                           {1024, "notesHeld", 2}, {1024, "source", 62}, {1024, "target", 67}, {1024, "noteOn", 1},
                           {2048, "notesHeld", 1}, {2048, "source", 67}, {2048, "target", 55}, {2048, "noteOn", 1},
                           {3072, "force", 1}, {3072, "source", 55}, {3072, "target", 60}, {3072, "noteOn", 1}},
                          "force off: one key held jumps (frames 0, 2048), two keys glide (1024); force on glides (3072)"));
}
ORACLE_CASE("utilities/portamento_slope", "bypass") {
  return portamento(glide({{"source", 48}, {"target", 60}, {"time", 0.001}, {"force", 1}},
                          {{0, "noteOn", 1}, {1024, "target", 72}, {2048, "time", 0.0011}, {2048, "noteOn", 1},
                           {2048, "source", 72}, {2048, "target", 50}},
                          "time 1 ms is bypassed (the target, at once); 1.1 ms glides within one block"));
}

ORACLE_CASE("utilities/legato_filter", "retrigger") {
  Run run;
  run.params = {{"legato", 0}};
  run.events = triggers({{100, 2}, {500, 2}, {900, 5}, {1000, 2}, {1300, 2}, {2100, 6}, {2500, 2}});
  run.note = "legato off: every trigger passes";
  return legato(run);
}
ORACLE_CASE("utilities/legato_filter", "legato") {
  Run run;
  run.params = {{"legato", 1}};
  run.events = triggers({{100, 2}, {500, 2}, {900, 5}, {1000, 2}, {1300, 2}, {1500, 6}, {1700, 2}, {2100, 2},
                         {2500, 2}, {3100, 2}, {3500, 3}, {3600, 2}, {3900, 2}, {4000, 1}});
  run.events.push_back({2048, "legato", 0});
  run.events.push_back({3072, "legato", 1});
  run.note = "legato on: a note-on after a note-on is dropped; legato off from frame 2048, on again from 3072";
  return legato(run);
}
