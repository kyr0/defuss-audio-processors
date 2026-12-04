// Oracle driver and fixture writer; see oracle.h. Usage: vital-oracle <fixtures dir> [module prefix]
// The JSON holds no timestamp, so a rerun on the same host writes the same bytes (VERIFIED: 2026-12-04, 20 files).
#include "oracle.h"

#include <cmath>
#include <cstdint>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <stdexcept>

#include "json/json.h"

#ifndef ORACLE_FLAGS
#define ORACLE_FLAGS ""
#endif
#ifndef ORACLE_HARNESS
#define ORACLE_HARNESS ""
#endif

namespace oracle {
namespace {

const char* kVitalCommit = "636ca0ef517a4db087a6a08a6a8a5e704e21f836";

struct Registered {
  std::string module, name;
  std::function<Recording()> record;
};
std::vector<Registered>& registry() {
  static std::vector<Registered> cases;
  return cases;
}

// 32-bit LCG, uniform in [-0.5, 0.5): the same generator as tests/dsp.ts noise() scaled by 0.5.
std::vector<float> lcg(uint32_t seed) {
  std::vector<float> x(kFrames);
  for (float& v : x) {
    seed = seed * 1664525u + 1013904223u;
    v = (float)((double)seed / 4294967296.0 - 0.5);
  }
  return x;
}

std::map<std::string, std::pair<Channels, std::string>> makeSignals() {
  std::map<std::string, std::pair<Channels, std::string>> s;
  auto both = [](std::vector<float> x) { return Channels{x, x}; };
  std::vector<float> x(kFrames, 0.0f);
  x[0] = 1.0f;
  s["impulse"] = {both(x), "1 at frame 0, then 0; both channels"};
  s["noise"] = {Channels{lcg(1), lcg(2)}, "uniform in [-0.5, 0.5): LCG s = s * 1664525 + 1013904223, v = s / 2^32 - 0.5; seed 1 left, 2 right"};
  for (int i = 0; i < kFrames; i++) {
    double t = (double)i / kSampleRate, T = (double)kFrames / kSampleRate, k = std::log(1000.0);
    x[i] = (float)(0.5 * std::sin(2.0 * M_PI * 20.0 * T / k * (std::exp(k * t / T) - 1.0)));
  }
  s["sweep"] = {both(x), "0.5 * sin, exponential sweep from 20 Hz to 20 kHz over the 4096 frames; both channels"};
  for (int i = 0; i < kFrames; i++) x[i] = (float)(0.5 * std::sin(2.0 * M_PI * 440.0 * i / kSampleRate));
  s["sine"] = {both(x), "0.5 * sin(2 pi 440 t); both channels"};
  Channels burst{lcg(3), lcg(4)};
  for (int i = 1024; i < kFrames; i++) burst.left[i] = burst.right[i] = 0.0f;
  s["burst"] = {burst, "noise (LCG seeds 3 left, 4 right) for frames 0 to 1023, then silence"};
  s["step"] = {both(std::vector<float>(kFrames, 0.5f)), "0.5 from frame 0; both channels"};
  s["silence"] = {both(std::vector<float>(kFrames, 0.0f)), "0; both channels"};
  return s;
}

const std::map<std::string, std::pair<Channels, std::string>>& signals() {
  static const auto s = makeSignals();
  return s;
}

void writeF32(const std::filesystem::path& path, const std::vector<std::vector<float>>& channels) {
  std::ofstream out(path, std::ios::binary);
  for (const auto& c : channels) out.write(reinterpret_cast<const char*>(c.data()), (std::streamsize)(c.size() * sizeof(float)));
}

void writeJson(const std::filesystem::path& path, const nlohmann::json& j) {
  std::ofstream(path) << j.dump(2) << "\n";
}

std::string arch() {
#if defined(__aarch64__)
  return "arm64";
#elif defined(__x86_64__)
  return "x86_64";
#else
  return "other";
#endif
}

}  // namespace

const Channels& signal(const std::string& name) { return signals().at(name).first; }

int add(const std::string& module, const std::string& name, std::function<Recording()> record) {
  registry().push_back({module, name, std::move(record)});
  return 0;
}

std::vector<std::vector<float>> drive(vital::Processor& p, int audio_index, Run& run,
                                      const std::vector<std::pair<int, int>>& capture) {
  vital::Output audio(vital::kMaxBufferSize);
  if (audio_index >= 0) p.plug(&audio, audio_index);
  for (const auto& [name, value] : run.params) run.values.at(name)->set((float)value);
  for (const auto& e : run.events)
    if (e.frame % kBlock) throw std::runtime_error("event off a block boundary: " + e.param);
  const Channels* in = run.input.empty() ? nullptr : &signal(run.input);
  std::vector<std::vector<float>> out(capture.size(), std::vector<float>(run.frames));
  for (int b = 0; b < run.frames; b += kBlock) {
    int n = std::min(kBlock, run.frames - b);
    for (const auto& e : run.events)
      if (e.frame == b) run.values.at(e.param)->set((float)e.value);
    for (int i = 0; i < n && in; i++) {
      float l = b + i < kFrames ? in->left[b + i] : 0.0f, r = b + i < kFrames ? in->right[b + i] : 0.0f;
      audio.buffer[i] = vital::poly_float(l, r, l, r);
    }
    if (run.before) run.before(b);
    p.process(n);
    for (size_t k = 0; k < capture.size(); k++)
      for (int i = 0; i < n; i++) out[k][b + i] = p.output(capture[k].first)->buffer[i][capture[k].second];
  }
  return out;
}

}  // namespace oracle

int main(int argc, char** argv) {
  namespace fs = std::filesystem;
  if (argc < 2) {
    std::fprintf(stderr, "usage: %s <fixtures dir> [module prefix]\n", argv[0]);
    return 2;
  }
  fs::path root = argv[1];
  std::string only = argc > 2 ? argv[2] : "";
  fs::create_directories(root / "inputs");
  for (const auto& [name, signal] : oracle::signals()) {
    oracle::writeF32(root / "inputs" / (name + ".f32"), {signal.first.left, signal.first.right});
    oracle::writeJson(root / "inputs" / (name + ".json"),
                      {{"name", name}, {"sampleRate", oracle::kSampleRate}, {"frames", oracle::kFrames}, {"channels", 2},
                       {"layout", "planar float32 little-endian: left, then right"}, {"definition", signal.second}});
  }
  int written = 0;
  for (const auto& c : oracle::registry()) {
    if (c.module.rfind(only, 0) != 0) continue;
    oracle::Recording r = c.record();
    fs::path dir = root / c.module;
    fs::create_directories(dir);
    oracle::writeF32(dir / (c.name + ".f32"), r.output);
    nlohmann::json events = nlohmann::json::array();
    for (const auto& e : r.run.events) events.push_back({{"frame", e.frame}, {"param", e.param}, {"value", e.value}});
    oracle::writeJson(dir / (c.name + ".json"), {
      {"module", c.module}, {"case", c.name}, {"note", r.run.note},
      {"vital", {{"commit", oracle::kVitalCommit}, {"sources", r.run.sources}}},
      {"oracle", {{"compiler", __VERSION__}, {"arch", oracle::arch()}, {"flags", ORACLE_FLAGS}, {"harness", ORACLE_HARNESS}}},
      {"sampleRate", oracle::kSampleRate}, {"block", oracle::kBlock}, {"frames", r.run.frames},
      {"input", r.run.input.empty() ? nlohmann::json(nullptr) : nlohmann::json({{"name", r.run.input}, {"file", "../../inputs/" + r.run.input + ".f32"}})},
      {"params", r.run.params}, {"events", events},
      {"output", {{"file", c.name + ".f32"}, {"channels", r.output.size()}, {"layout", "planar float32 little-endian"}}},
    });
    written++;
  }
  std::printf("%d fixtures written to %s\n", written, root.c_str());
  return written ? 0 : 1;
}
