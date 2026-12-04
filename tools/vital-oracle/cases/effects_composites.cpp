// Oracle cases of Vital's composite effects: effects/chorus, effects/flanger and effects/equalizer. Vital builds them
// only as SynthModules (vendor/vital/src/synthesis/modules/), and those do not compile here: synth_module.h includes
// synth_types.h, which is not vendored, and their controls come from Parameters (synth_parameters.h, not vendored
// either). So each recorder below is a Processor that owns the module's processors (MultiDelay, StereoDelay,
// DigitalSvf, SmoothValue) and drives them with the module's processWithInput body, copied line for line; only the
// module's control outputs become plain inputs, carrying the values the module's value scales would produce. Parameter
// names and values are the ports' (src/effects/<module>.ts).
// VERIFIED: tests/effects/{chorus,flanger,equalizer}.test.ts read every recording written here.
#include "../oracle.h"

#include <memory>

#include "delay.h"
#include "digital_svf.h"
#include "futils.h"
#include "smooth_value.h"
#include "synth_constants.h"

using namespace oracle;

namespace {

// A vital::Value per parameter (audio rate), plugged into `index`; initial values from run.params, else the defaults.
struct Values {
  std::vector<std::unique_ptr<vital::Value>> owned;
  void add(vital::Processor& p, Run& run, const std::string& name, int index, double initial) {
    owned.push_back(std::make_unique<vital::Value>((float)initial));
    p.plug(owned.back().get(), index);
    run.values[name] = owned.back().get();
    if (!run.params.count(name)) run.params[name] = initial;
  }
};

// A reset is an event {frame, "reset", 1}: the recorder's hardReset before the block that starts there.
void resetOnEvents(Run& run, vital::Processor& p, vital::Value& unplugged) {
  run.values["reset"] = &unplugged;
  run.before = [&run, &p](int block) {
    for (const auto& e : run.events)
      if (e.param == "reset" && e.frame == block) p.hardReset();
  };
}

// ChorusModule (chorus_module.cpp). Its sample rate reaches the delays here, which ChorusModule never does: they are
// idle processors and ProcessorRouter::setSampleRate skips those, so in Vital they run at 44,100 Hz (see
// c/effects/chorus.h); the port runs them at the true rate.
class Chorus : public vital::Processor {
 public:
  static constexpr vital::mono_float kMaxChorusModulation = 0.03f;
  static constexpr vital::mono_float kMaxChorusDelay = 0.08f;
  static constexpr int kMaxDelayPairs = 4;
  enum { kAudio, kWet, kFrequency, kFeedback, kCutoff, kSpread, kVoices, kModDepth, kDelay1, kDelay2, kNumInputs };

  Chorus() : vital::Processor(kNumInputs, 1), phase_(0.0f), wet_(0.0f), dry_(0.0f), last_num_voices_(0) {
    int max_samples = kMaxChorusDelay * vital::kMaxSampleRate + 1;
    for (int i = 0; i < kMaxDelayPairs; ++i) delays_[i] = std::make_unique<vital::MultiDelay>(max_samples);
  }
  vital::Processor* clone() const override { return nullptr; }

  // ChorusModule::init's plugs, once the inputs are plugged.
  void connect() {
    for (int i = 0; i < kMaxDelayPairs; ++i) {
      delays_[i]->plug(&delay_frequencies_[i], vital::MultiDelay::kFrequency);
      delays_[i]->plug(input(kFeedback)->source, vital::MultiDelay::kFeedback);
      delays_[i]->plug(&vital::constants::kValueOne, vital::MultiDelay::kWet);
      delays_[i]->plug(input(kCutoff)->source, vital::MultiDelay::kFilterCutoff);
      delays_[i]->plug(input(kSpread)->source, vital::MultiDelay::kFilterSpread);
      delays_[i]->plug(&delay_style_, vital::MultiDelay::kStyle);
    }
  }
  void setSampleRate(int sample_rate) override {
    vital::Processor::setSampleRate(sample_rate);
    for (auto& delay : delays_) delay->setSampleRate(sample_rate);
  }
  // ChorusModule::enable(true) after its process(1).
  void hardReset() override {
    wet_ = 0.0f;
    dry_ = 0.0f;
    for (int i = 0; i < kMaxDelayPairs; ++i) delays_[i]->hardReset();
  }
  void process(int num_samples) override { processWithInput(input(kAudio)->source->buffer, num_samples); }

  int getNextNumVoicePairs() {
    int num_voice_pairs = input(kVoices)->at(0)[0];
    for (int i = last_num_voices_; i < num_voice_pairs; ++i) delays_[i]->reset(vital::constants::kFullMask);
    last_num_voices_ = num_voice_pairs;
    return num_voice_pairs;
  }

  // ChorusModule::processWithInput; control outputs read as input(...)->at(0).
  void processWithInput(const vital::poly_float* audio_in, int num_samples) override {
    using namespace vital;
    poly_float frequency = input(kFrequency)->at(0);
    poly_float delta_phase = (frequency * num_samples) * (1.0f / getSampleRate());
    phase_ = utils::mod(phase_ + delta_phase);

    poly_float* audio_out = output()->buffer;
    for (int s = 0; s < num_samples; ++s) {
      poly_float sample = audio_in[s] & constants::kFirstMask;
      audio_out[s] = sample + utils::swapVoices(sample);
    }

    int num_voices = getNextNumVoicePairs();

    poly_float delay1 = input(kDelay1)->at(0);
    poly_float delay2 = input(kDelay2)->at(0);
    poly_float delay_time = utils::maskLoad(delay2, delay1, constants::kFirstMask);
    poly_float average_delay = (delay_time + utils::swapVoices(delay_time)) * 0.5f;
    for (int i = 0; i < num_voices; ++i) {
      float pair_offset = i * 0.25f / num_voices;
      poly_float right_offset = (poly_float(0.25f) & constants::kRightMask);
      poly_float phase = phase_ + right_offset + (poly_float(0.5f) & ~constants::kFirstMask) + pair_offset;

      poly_float mod_depth = input(kModDepth)->at(0) * kMaxChorusModulation;
      poly_float mod = utils::sin(phase * vital::kPi * 2.0f) * 0.5f + 1.0f;
      float delay_t = 0.0f;
      if (i > 0) delay_t = i / (num_voices - 1.0f);
      poly_float delay = mod * mod_depth + utils::interpolate(delay_time, average_delay, delay_t);

      vital::poly_float delay_frequency = poly_float(1.0f) / utils::max(0.00001f, delay);
      delay_frequencies_[i].set(delay_frequency);
      delays_[i]->processWithInput(audio_out, num_samples);
    }

    poly_float current_wet = wet_;
    poly_float current_dry = dry_;

    poly_float wet_value = utils::clamp(input(kWet)->at(0), 0.0f, 1.0f);
    wet_ = futils::equalPowerFade(wet_value);
    dry_ = futils::equalPowerFadeInverse(wet_value);

    mono_float tick_increment = 1.0f / num_samples;
    poly_float delta_wet = (wet_ - current_wet) * tick_increment;
    poly_float delta_dry = (dry_ - current_dry) * tick_increment;

    utils::zeroBuffer(audio_out, num_samples);

    for (int i = 0; i < num_voices; ++i) {
      const poly_float* delay_out = delays_[i]->output()->buffer;
      for (int s = 0; s < num_samples; ++s) {
        poly_float sample_out = delay_out[s] * 0.5f;
        audio_out[s] += sample_out + utils::swapVoices(sample_out);
      }
    }

    for (int s = 0; s < num_samples; ++s) {
      current_dry += delta_dry;
      current_wet += delta_wet;
      audio_out[s] = current_dry * audio_in[s] + current_wet * audio_out[s];
    }
  }

 private:
  vital::poly_float phase_, wet_, dry_;
  int last_num_voices_;
  vital::cr::Value delay_frequencies_[kMaxDelayPairs];
  vital::cr::Value delay_style_{(float)vital::MultiDelay::kMono};
  std::unique_ptr<vital::MultiDelay> delays_[kMaxDelayPairs];
};

const std::vector<std::string> kDelaySources = {"src/synthesis/effects/delay.h", "src/synthesis/effects/delay.cpp",
                                                "src/synthesis/lookups/memory.h",
                                                "src/synthesis/filters/one_pole_filter.h"};

Recording chorus(Run run) {
  Chorus c;
  Values v;
  v.add(c, run, "wet", Chorus::kWet, 0.5);
  v.add(c, run, "frequency", Chorus::kFrequency, 0.125);
  v.add(c, run, "feedback", Chorus::kFeedback, 0.4);
  v.add(c, run, "filterCutoff", Chorus::kCutoff, 60);
  v.add(c, run, "filterSpread", Chorus::kSpread, 1);
  v.add(c, run, "voices", Chorus::kVoices, 4);
  v.add(c, run, "modDepth", Chorus::kModDepth, 0.5);
  v.add(c, run, "delay1", Chorus::kDelay1, 0.001953125);
  v.add(c, run, "delay2", Chorus::kDelay2, 0.0078125);
  c.connect();
  c.setSampleRate(kSampleRate);
  vital::Value unplugged;
  resetOnEvents(run, c, unplugged);
  run.sources = {"src/synthesis/modules/chorus_module.h", "src/synthesis/modules/chorus_module.cpp"};
  run.sources.insert(run.sources.end(), kDelaySources.begin(), kDelaySources.end());
  return {run, drive(c, Chorus::kAudio, run, {{0, 0}, {0, 1}})};
}

// FlangerModule (flanger_module.cpp), with the delay at the recording's rate as for the chorus above.
class Flanger : public vital::Processor {
 public:
  static constexpr vital::mono_float kFlangerDelayRange = 0.01f;
  static constexpr vital::mono_float kModulationDelayBuffer = 0.0005f;
  static constexpr int kMaxSamples = 40000;
  enum { kAudio, kWet, kFrequency, kFeedback, kCenter, kModDepth, kPhaseOffset, kNumInputs };

  Flanger() : vital::Processor(kNumInputs, 1), phase_(0.0f), delay_(std::make_unique<vital::StereoDelay>(kMaxSamples)) {
    delay_->useOutput(output());
  }
  vital::Processor* clone() const override { return nullptr; }

  // FlangerModule::init's plugs, once the inputs are plugged.
  void connect() {
    delay_->plug(&delay_frequency_, vital::StereoDelay::kFrequency);
    delay_->plug(input(kFeedback)->source, vital::StereoDelay::kFeedback);
    delay_->plug(input(kWet)->source, vital::StereoDelay::kWet);
    delay_->plug(&delay_style_, vital::StereoDelay::kStyle);
  }
  void setSampleRate(int sample_rate) override {
    vital::Processor::setSampleRate(sample_rate);
    delay_->setSampleRate(sample_rate);
  }
  void hardReset() override { delay_->hardReset(); }
  void process(int num_samples) override { processWithInput(input(kAudio)->source->buffer, num_samples); }

  // FlangerModule::processWithInput; control outputs read as input(...)->at(0).
  void processWithInput(const vital::poly_float* audio_in, int num_samples) override {
    using namespace vital;
    static constexpr float kMaxFrequency = 20000.0f;

    poly_float frequency = input(kFrequency)->at(0);
    poly_float delta_phase = (frequency * num_samples) / getSampleRate();
    phase_ = utils::mod(phase_ + delta_phase);

    poly_float phase_offset = input(kPhaseOffset)->at(0);
    poly_float right_offset = (phase_offset & constants::kRightMask);
    poly_float phase_total = phase_ - phase_offset / 2.0f + right_offset;

    poly_float mod = input(kModDepth)->at(0) * (utils::triangleWave(phase_total) * 2.0f - 1.0f) + 1.0f;
    poly_float delay = poly_float(1.0f) / utils::midiNoteToFrequency(input(kCenter)->at(0));
    delay = (delay - kModulationDelayBuffer) * mod + kModulationDelayBuffer;
    poly_float delay_frequency = poly_float(1.0f) / utils::max(delay, 1.0f / kMaxFrequency);

    delay_frequency_.set(delay_frequency);
    delay_->processWithInput(audio_in, num_samples);
  }

 private:
  vital::poly_float phase_;
  vital::cr::Value delay_frequency_;
  vital::cr::Value delay_style_{(float)vital::StereoDelay::kClampedUnfiltered};
  std::unique_ptr<vital::StereoDelay> delay_;
};

Recording flanger(Run run) {
  Flanger f;
  Values v;
  v.add(f, run, "wet", Flanger::kWet, 0.5);
  v.add(f, run, "frequency", Flanger::kFrequency, 4);
  v.add(f, run, "feedback", Flanger::kFeedback, 0.5);
  v.add(f, run, "center", Flanger::kCenter, 64);
  v.add(f, run, "modDepth", Flanger::kModDepth, 0.5);
  v.add(f, run, "phaseOffset", Flanger::kPhaseOffset, 0.33333333);
  f.connect();
  f.setSampleRate(kSampleRate);
  vital::Value unplugged;
  resetOnEvents(run, f, unplugged);
  run.sources = {"src/synthesis/modules/flanger_module.h", "src/synthesis/modules/flanger_module.cpp"};
  run.sources.insert(run.sources.end(), kDelaySources.begin(), kDelaySources.end());
  return {run, drive(f, Flanger::kAudio, run, {{0, 0}, {0, 1}})};
}

// EqualizerModule (equalizer_module.cpp): its six DigitalSvfs set up as init() sets them up, and its three cutoffs as
// the audio-rate SmoothValues that createMonoModControl(name, true, true) builds (their ModulationSum adds them to 0
// and their ValueSwitch passes them on, both exact for these positive notes). The mono router processes an enabled
// SmoothValue before the filters, as SynthModule::process does. Vital never passes the host rate to these controls
// (EqualizerModule::setSampleRate sets only the filters'), so they smooth for 44,100 Hz there; here they get the
// recording's rate, as in the port.
class Equalizer : public vital::Processor {
 public:
  enum { kAudio, kLowMode, kLowGain, kLowResonance, kBandMode, kBandGain, kBandResonance, kHighMode, kHighGain,
         kHighResonance, kNumInputs };

  Equalizer() : vital::Processor(kNumInputs, 1), low_cutoff_(40.0f), band_cutoff_(80.0f), high_cutoff_(100.0f) {
    high_pass_.setDriveCompensation(false);
    high_pass_.setBasic(true);
    notch_.setDriveCompensation(false);
    notch_.setBasic(true);
    low_pass_.setDriveCompensation(false);
    low_pass_.setBasic(true);
  }
  vital::Processor* clone() const override { return nullptr; }

  // EqualizerModule::init's plugs, once the inputs are plugged.
  void connect() {
    using vital::DigitalSvf;
    high_pass_.plug(&kPass, DigitalSvf::kStyle);
    high_pass_.plug(&vital::constants::kValueTwo, DigitalSvf::kPassBlend);
    high_pass_.plug(&low_cutoff_, DigitalSvf::kMidiCutoff);
    high_pass_.plug(input(kLowResonance)->source, DigitalSvf::kResonance);

    low_shelf_.plug(&kShelving, DigitalSvf::kStyle);
    low_shelf_.plug(&vital::constants::kValueZero, DigitalSvf::kPassBlend);
    low_shelf_.plug(&low_cutoff_, DigitalSvf::kMidiCutoff);
    low_shelf_.plug(input(kLowResonance)->source, DigitalSvf::kResonance);
    low_shelf_.plug(input(kLowGain)->source, DigitalSvf::kGain);

    band_shelf_.plug(&kShelving, DigitalSvf::kStyle);
    band_shelf_.plug(&vital::constants::kValueOne, DigitalSvf::kPassBlend);
    band_shelf_.plug(&band_cutoff_, DigitalSvf::kMidiCutoff);
    band_shelf_.plug(input(kBandResonance)->source, DigitalSvf::kResonance);
    band_shelf_.plug(input(kBandGain)->source, DigitalSvf::kGain);

    notch_.plug(&kNotch, DigitalSvf::kStyle);
    notch_.plug(&vital::constants::kValueOne, DigitalSvf::kPassBlend);
    notch_.plug(&band_cutoff_, DigitalSvf::kMidiCutoff);
    notch_.plug(input(kBandResonance)->source, DigitalSvf::kResonance);

    low_pass_.plug(&kPass, DigitalSvf::kStyle);
    low_pass_.plug(&vital::constants::kValueZero, DigitalSvf::kPassBlend);
    low_pass_.plug(&high_cutoff_, DigitalSvf::kMidiCutoff);
    low_pass_.plug(input(kHighResonance)->source, DigitalSvf::kResonance);

    high_shelf_.plug(&kShelving, DigitalSvf::kStyle);
    high_shelf_.plug(&vital::constants::kValueTwo, DigitalSvf::kPassBlend);
    high_shelf_.plug(&high_cutoff_, DigitalSvf::kMidiCutoff);
    high_shelf_.plug(input(kHighResonance)->source, DigitalSvf::kResonance);
    high_shelf_.plug(input(kHighGain)->source, DigitalSvf::kGain);
  }
  // EqualizerModule::setSampleRate, plus the smoothers (see above).
  void setSampleRate(int sample_rate) override {
    vital::Processor::setSampleRate(sample_rate);
    for (vital::Processor* p : filters()) p->setSampleRate(sample_rate);
    for (vital::SmoothValue* s : cutoffs()) s->setSampleRate(sample_rate);
  }
  // EqualizerModule::hardReset.
  void hardReset() override {
    for (vital::Processor* p : filters()) p->reset(vital::constants::kFullMask);
  }
  void process(int num_samples) override {
    for (vital::SmoothValue* s : cutoffs())
      if (s->enabled()) s->process(num_samples);
    processWithInput(input(kAudio)->source->buffer, num_samples);
  }

  // EqualizerModule::processWithInput, without the display memory; the mode controls read as input(...)->at(0).
  void processWithInput(const vital::poly_float* audio_in, int num_samples) override {
    Processor* low_processor = input(kLowMode)->at(0)[0] ? (Processor*)&high_pass_ : &low_shelf_;
    Processor* band_processor = input(kBandMode)->at(0)[0] ? (Processor*)&notch_ : &band_shelf_;
    Processor* high_processor = input(kHighMode)->at(0)[0] ? (Processor*)&low_pass_ : &high_shelf_;

    low_processor->processWithInput(audio_in, num_samples);
    band_processor->processWithInput(low_processor->output()->buffer, num_samples);
    high_processor->processWithInput(band_processor->output()->buffer, num_samples);

    const vital::poly_float* output_buffer = high_processor->output()->buffer;
    for (int i = 0; i < num_samples; ++i) output()->buffer[i] = output_buffer[i];
  }

  vital::SmoothValue low_cutoff_, band_cutoff_, high_cutoff_;

 private:
  std::vector<vital::Processor*> filters() {
    return {&high_pass_, &low_shelf_, &band_shelf_, &notch_, &low_pass_, &high_shelf_};
  }
  std::vector<vital::SmoothValue*> cutoffs() { return {&low_cutoff_, &band_cutoff_, &high_cutoff_}; }

  const vital::cr::Value kPass{(float)vital::DigitalSvf::k12Db};
  const vital::cr::Value kNotch{(float)vital::DigitalSvf::kNotchPassSwap};
  const vital::cr::Value kShelving{(float)vital::DigitalSvf::kShelving};
  vital::DigitalSvf high_pass_, low_shelf_, band_shelf_, notch_, low_pass_, high_shelf_;
};

Recording equalizer(Run run) {
  Equalizer e;
  Values v;
  v.add(e, run, "lowMode", Equalizer::kLowMode, 0);
  v.add(e, run, "lowGain", Equalizer::kLowGain, 0);
  v.add(e, run, "lowResonance", Equalizer::kLowResonance, 0.1);
  v.add(e, run, "bandMode", Equalizer::kBandMode, 0);
  v.add(e, run, "bandGain", Equalizer::kBandGain, 0);
  v.add(e, run, "bandResonance", Equalizer::kBandResonance, 0.2);
  v.add(e, run, "highMode", Equalizer::kHighMode, 0);
  v.add(e, run, "highGain", Equalizer::kHighGain, 0);
  v.add(e, run, "highResonance", Equalizer::kHighResonance, 0.1);
  const std::pair<const char*, vital::SmoothValue*> cutoffs[] = {
    {"lowCutoff", &e.low_cutoff_}, {"bandCutoff", &e.band_cutoff_}, {"highCutoff", &e.high_cutoff_}};
  const double defaults[] = {40, 80, 100};
  for (int i = 0; i < 3; ++i) {
    run.values[cutoffs[i].first] = cutoffs[i].second;
    if (!run.params.count(cutoffs[i].first)) run.params[cutoffs[i].first] = defaults[i];
  }
  e.connect();
  e.setSampleRate(kSampleRate);
  vital::Value unplugged;
  resetOnEvents(run, e, unplugged);
  run.sources = {"src/synthesis/modules/equalizer_module.h", "src/synthesis/modules/equalizer_module.cpp",
                 "src/synthesis/filters/digital_svf.h", "src/synthesis/filters/digital_svf.cpp",
                 "src/synthesis/filters/synth_filter.h", "src/synthesis/filters/synth_filter.cpp",
                 "src/synthesis/utilities/smooth_value.h", "src/synthesis/utilities/smooth_value.cpp"};
  return {run, drive(e, Equalizer::kAudio, run, {{0, 0}, {0, 1}})};
}

Run make(const std::string& input, std::map<std::string, double> params, std::vector<Event> events,
         const std::string& note, int frames = kFrames) {
  Run run;
  run.input = input;
  run.params = std::move(params);
  run.events = std::move(events);
  run.note = note;
  run.frames = frames;
  return run;
}

}  // namespace

ORACLE_CASE("effects/chorus", "noise") {
  return chorus(make("noise", {}, {{2048, "voices", 2}, {2048, "frequency", 3}, {3072, "voices", 4}},
                     "defaults (4 pairs, 0.125 Hz, 0.5 depth, 1.95 and 7.81 ms, feedback 0.4, wet 0.5); 2 pairs at 3 "
                     "Hz from frame 2048; 4 pairs again from 3072, the two switched-off pairs resuming their state",
                     8192));
}
ORACLE_CASE("effects/chorus", "sine") {
  return chorus(make("sine", {{"wet", 1}, {"frequency", 8}, {"modDepth", 1}, {"voices", 1}, {"feedback", -0.9},
                              {"delay1", 0.02}, {"delay2", 0.0009765625}},
                     {{1024, "filterCutoff", 100}, {1024, "filterSpread", 0.1}, {2048, "voices", 3},
                      {3072, "wet", 0.3}, {3072, "feedback", 0.95}},
                     "fully wet, 8 Hz, full depth, one pair at the extreme delays with feedback -0.9; a narrow band at "
                     "note 100 from frame 1024; 3 pairs from 2048; wet 0.3 and feedback 0.95 from 3072",
                     8192));
}
ORACLE_CASE("effects/chorus", "burst") {
  return chorus(make("burst", {{"wet", 0.8}, {"frequency", 1.5}, {"voices", 3}, {"delay1", 0.012}},
                     {{1536, "reset", 1}, {2560, "modDepth", 0.1}},
                     "3 pairs, 1.5 Hz, wet 0.8; a reset at frame 1536 clears the delays and fades the output in again; "
                     "depth 0.1 from 2560",
                     8192));
}

ORACLE_CASE("effects/flanger", "noise") {
  return flanger(make("noise", {}, {{2048, "feedback", -0.8}, {2048, "center", 40}, {3072, "phaseOffset", 0}},
                      "defaults (4 Hz, center note 64, depth 0.5, feedback 0.5, offset 1/3, wet 0.5); feedback -0.8 at "
                      "note 40 from frame 2048; channels in phase from 3072",
                      8192));
}
ORACLE_CASE("effects/flanger", "sweep") {
  return flanger(make("sweep", {{"frequency", 0.03125}, {"modDepth", 1}, {"feedback", 0.95}, {"center", 100}},
                      {{1024, "wet", 0.25}, {2048, "center", 8}, {3072, "feedback", 1}, {3072, "frequency", 4}},
                      "slowest LFO at full depth near note 100 with feedback 0.95; wet 0.25 from frame 1024; note 8 "
                      "(the longest delay) from 2048; feedback 1 (hardTanh-clamped) at 4 Hz from 3072",
                      8192));
}
ORACLE_CASE("effects/flanger", "burst") {
  return flanger(make("burst", {{"feedback", 0.9}, {"modDepth", 0}}, {{1536, "reset", 1}, {2560, "modDepth", 1}},
                      "depth 0 (a fixed comb at note 64) with feedback 0.9; a reset at frame 1536 clears the delay; "
                      "full depth from 2560",
                      8192));
}

ORACLE_CASE("effects/equalizer", "noise") {
  return equalizer(make("noise", {{"lowGain", 9}, {"bandGain", -12}, {"bandResonance", 0.6}, {"highGain", 6}},
                        {{1024, "lowCutoff", 60}, {2048, "bandCutoff", 100}, {2048, "highResonance", 0.9},
                         {3072, "highGain", -15}},
                        "shelves +9 and +6 dB, a -12 dB peak at resonance 0.6; the low cutoff glides from note 40 "
                        "to 60 from frame 1024, the peak from 80 to 100 from 2048 (high resonance 0.9 there); high "
                        "shelf -15 dB from 3072",
                        8192));
}
ORACLE_CASE("effects/equalizer", "sweep") {
  return equalizer(make("sweep", {{"lowMode", 1}, {"bandMode", 1}, {"highMode", 1}, {"lowCutoff", 50},
                                  {"lowResonance", 0.5}, {"bandResonance", 0.3}, {"highCutoff", 110}},
                        {{2048, "lowMode", 0}, {2048, "lowGain", -9}, {3072, "bandMode", 0}, {3072, "bandGain", 15}},
                        "high pass (gliding to note 50), notch at 80, low pass at 110; a -9 dB low shelf from frame "
                        "2048; a +15 dB peak from 3072",
                        8192));
}
ORACLE_CASE("effects/equalizer", "impulse") {
  return equalizer(make("impulse", {{"lowGain", -6}, {"bandGain", 6}, {"highGain", 3}}, {},
                        "default cutoffs (no glide) with -6, +6 and +3 dB: the first block ramps every gain in from 0, "
                        "then the impulse response rings out"));
}
ORACLE_CASE("effects/equalizer", "burst") {
  return equalizer(make("burst", {{"bandGain", 12}, {"bandResonance", 1}}, {{512, "reset", 1}, {1536, "highMode", 1}},
                        "a +12 dB peak at full resonance; a reset at frame 512 clears the filters mid-burst; the high "
                        "band switches to its low pass from 1536",
                        8192));
}
