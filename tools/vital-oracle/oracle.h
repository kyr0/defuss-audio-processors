// Reference recorder: drives Vital's original modules (vendor/vital) natively and writes their output as fixtures
// that the ports in c/<group>/ are tested against. Every case runs at 48 kHz in 64-sample blocks, the control block
// of the ports, and parameter changes land on block boundaries. VERIFIED: make oracle reproduced all 20 fixture files
// byte for byte on 2026-12-04, and tests/filters/dc_filter.test.ts matches the port to the recording with tolerance 0.
#pragma once

#include <functional>
#include <map>
#include <string>
#include <utility>
#include <vector>

#include "processor.h"
#include "value.h"

namespace oracle {

constexpr int kSampleRate = 48000;
constexpr int kFrames = 4096;
constexpr int kBlock = 64;

struct Channels {
  std::vector<float> left, right;
};

// The shared stereo inputs, kFrames long, written to tests/fixtures/inputs/<name>.f32: impulse, noise, sweep, sine,
// burst, step, silence. Their definitions are in oracle.cpp and in each input's JSON.
const Channels& signal(const std::string& name);

struct Event {
  int frame;  // a multiple of kBlock
  std::string param;
  double value;
};

// One run of a module. A case creates the processor and one vital::Value per parameter, plugs them, fills a Run and
// calls drive(). Parameter values are in Vital's own units and are recorded as such.
struct Run {
  std::string input = "silence";               // audio input signal, "" for a module without audio input
  std::vector<std::string> sources;            // Vital files the module is ported from, relative to vendor/vital
  std::map<std::string, double> params;        // initial values
  std::vector<Event> events;                   // later changes
  std::map<std::string, vital::Value*> values; // parameter name -> the Value plugged into the processor
  int frames = kFrames;                        // longer than the input: silence follows
  std::function<void(int)> before;             // called before each block with its first frame (triggers)
  std::string note;                            // what the case shows
};

// Drives p block by block: the input signal goes into `audio_index` (lanes 0..3 = left, right, left, right; -1 for
// none), and each (output, lane) pair in `capture` becomes one recorded channel.
std::vector<std::vector<float>> drive(vital::Processor& p, int audio_index, Run& run,
                                      const std::vector<std::pair<int, int>>& capture);

struct Recording {
  Run run;
  std::vector<std::vector<float>> output;
};

int add(const std::string& module, const std::string& name, std::function<Recording()> record);

}  // namespace oracle

#define ORACLE_CAT2(a, b) a##b
#define ORACLE_CAT(a, b) ORACLE_CAT2(a, b)
// ORACLE_CASE("filters/dc_filter", "noise") { ...; return { run, drive(...) }; }
#define ORACLE_CASE(module, name)                                                                       \
  static oracle::Recording ORACLE_CAT(oracle_case_, __LINE__)();                                        \
  static int ORACLE_CAT(oracle_reg_, __LINE__) = oracle::add(module, name, ORACLE_CAT(oracle_case_, __LINE__)); \
  static oracle::Recording ORACLE_CAT(oracle_case_, __LINE__)()
