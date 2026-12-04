// Oracle cases of the shared helpers in c/lib/: Vital's own utils, futils, lookup, one-pole and memory code evaluated
// on input grids. A fixture lib/<helper>/grid.f32 holds the arguments as its first channels and Vital's results after
// them; tests/lib/helpers.test.ts evaluates the ports on the same arguments. Results are lane 0 of Vital's
// poly_float versions (the lanes compute alike), except pan_amplitude, which records the left and right lanes.
// VERIFIED: a full `make oracle` on 2026-12-04, after the move from cases/vital.cpp, rewrote these 48 recordings
// byte for byte; only their module names changed.
#include "../oracle.h"

#include <cmath>
#include <cstdint>

#include "memory.h"
#include "one_pole_filter.h"
#include "synth_constants.h"
#include "synth_filter.h"

using namespace oracle;
using vital::poly_float;

namespace {

constexpr int kGrid = 2048;
using Column = std::vector<float>;

const std::vector<std::string> kUtils = {"src/synthesis/framework/utils.h", "src/synthesis/framework/poly_utils.h",
                                         "src/synthesis/framework/poly_values.h"};
const std::vector<std::string> kFutils = {"src/synthesis/framework/futils.h", "src/synthesis/framework/poly_utils.h"};

// Uniform in [lo, hi), the 32-bit LCG of oracle.cpp.
struct Lcg {
  uint32_t s;
  float next(double lo, double hi) {
    s = s * 1664525u + 1013904223u;
    return (float)(lo + (hi - lo) * ((double)s / 4294967296.0));
  }
};

Column linspace(double lo, double hi, int n) {
  Column x(n);
  for (int i = 0; i < n; i++) x[i] = (float)(lo + (hi - lo) * i / (n - 1));
  return x;
}

Column concat(Column a, const Column& b) {
  a.insert(a.end(), b.begin(), b.end());
  return a;
}

Column random(uint32_t seed, double lo, double hi, int n = kGrid) {
  Lcg r{seed};
  Column x(n);
  for (float& v : x) v = r.next(lo, hi);
  return x;
}

// 2^u for u uniform in [lo, hi): positive values spread over many octaves.
Column logRandom(uint32_t seed, double lo, double hi, int n = kGrid) {
  Column x = random(seed, lo, hi, n);
  for (float& v : x) v = (float)std::exp2((double)v);
  return x;
}

// Integers, halves and their float neighbours, where rounding and truncation decide.
Column roundingPoints(int from, int to) {
  Column x;
  for (int k = from; k < to; k++)
    for (float v : {(float)k, k + 0.5f, std::nextafter(k + 0.5f, 1e9f), std::nextafter(k + 0.5f, -1e9f)}) x.push_back(v);
  return x;
}

Recording grid(const std::string& note, const std::vector<std::string>& sources, std::vector<Column> columns) {
  Recording r;
  r.run.input = "";
  r.run.note = note;
  r.run.sources = sources;
  r.run.frames = (int)columns[0].size();
  r.output = std::move(columns);
  return r;
}

template <typename F>
Recording unary(const std::string& note, const std::vector<std::string>& sources, const Column& x, F f) {
  Column y(x.size());
  for (size_t i = 0; i < x.size(); i++) y[i] = f(x[i]);
  return grid(note, sources, {x, y});
}

template <typename F>
Recording binary(const std::string& note, const std::vector<std::string>& sources, const Column& a, const Column& b, F f) {
  Column y(a.size());
  for (size_t i = 0; i < a.size(); i++) y[i] = f(a[i], b[i]);
  return grid(note, sources, {a, b, y});
}

template <typename F>
Recording ternary(const std::string& note, const std::vector<std::string>& sources, const Column& a, const Column& b,
                  const Column& c, F f) {
  Column y(a.size());
  for (size_t i = 0; i < a.size(); i++) y[i] = f(a[i], b[i], c[i]);
  return grid(note, sources, {a, b, c, y});
}

// Pairs with equal values and signed zeros first, then random values.
std::pair<Column, Column> minMaxArgs() {
  Column a = {0.0f, -0.0f, 0.0f, -0.0f, 1.0f, -1.0f, 0.5f}, b = {-0.0f, 0.0f, 0.0f, -0.0f, 1.0f, 1.0f, -0.5f};
  Column ra = random(11, -2, 2, kGrid - (int)a.size()), rb = random(12, -2, 2, kGrid - (int)b.size());
  return {concat(a, ra), concat(b, rb)};
}

const Column kRounding = concat(concat(roundingPoints(-256, 256), random(21, -1e6, 1e6, 1000)),
                                {3e9f, -3e9f, 2147483520.0f, -2147483648.0f, 8388607.5f, -8388607.5f, 0.0f, -0.0f});

float lane0(poly_float v) { return v[0]; }
float intLane0(vital::poly_int v) { return (float)(int32_t)v[0]; }

}  // namespace

// utils (exact arithmetic)
ORACLE_CASE("lib/min", "grid") {
  auto [a, b] = minMaxArgs();
  return binary("utils::min(poly_float, poly_float) = vminq_f32", kUtils, a, b,
                [](float x, float y) { return lane0(vital::utils::min(poly_float(x), poly_float(y))); });
}
ORACLE_CASE("lib/max", "grid") {
  auto [a, b] = minMaxArgs();
  return binary("utils::max(poly_float, poly_float) = vmaxq_f32", kUtils, a, b,
                [](float x, float y) { return lane0(vital::utils::max(poly_float(x), poly_float(y))); });
}
ORACLE_CASE("lib/clamp", "grid") {
  return ternary("utils::clamp(value, min, max) with poly_float bounds; some bounds cross (min > max)", kUtils,
                 random(31, -3, 3), random(32, -1, 0.2), random(33, -0.2, 1),
                 [](float v, float lo, float hi) { return lane0(vital::utils::clamp(poly_float(v), poly_float(lo), poly_float(hi))); });
}
ORACLE_CASE("lib/interpolate", "grid") {
  return ternary("utils::interpolate(from, to, t) = mulAdd(from, to - from, t)", kUtils, random(41, -10, 10),
                 random(42, -10, 10), random(43, -0.5, 1.5),
                 [](float a, float b, float t) { return lane0(vital::utils::interpolate(poly_float(a), poly_float(b), poly_float(t))); });
}
ORACLE_CASE("lib/mul_add", "grid") {
  // Wide exponents make a fused multiply-add differ from a + b * c in the last bit for many samples.
  Column a = logRandom(51, -20, 20), b = logRandom(52, -20, 20), c = logRandom(53, -20, 20);
  for (size_t i = 0; i < a.size(); i += 2) a[i] = -a[i];
  return ternary("utils::mulAdd(a, b, c) = a + b * c, two roundings (vmlaq_f32, -ffp-contract=off)", kUtils, a, b, c,
                 [](float x, float y, float z) { return lane0(vital::utils::mulAdd(x, y, z)); });
}
ORACLE_CASE("lib/to_int", "grid") {
  return unary("utils::toInt as float: vcvtq_s32_f32 truncates and saturates", kUtils, kRounding,
               [](float x) { return intLane0(vital::utils::toInt(x)); });
}
ORACLE_CASE("lib/floor", "grid") {
  return unary("utils::floor: truncation minus 1 where it lies above", kUtils, kRounding,
               [](float x) { return lane0(vital::utils::floor(x)); });
}
ORACLE_CASE("lib/ceil", "grid") {
  return unary("utils::ceil", kUtils, kRounding, [](float x) { return lane0(vital::utils::ceil(x)); });
}
ORACLE_CASE("lib/round", "grid") {
  return unary("utils::round = floor(x + 0.5)", kUtils, kRounding, [](float x) { return lane0(vital::utils::round(x)); });
}
ORACLE_CASE("lib/round_to_int", "grid") {
  return unary("utils::roundToInt as float", kUtils, kRounding, [](float x) { return intLane0(vital::utils::roundToInt(x)); });
}
ORACLE_CASE("lib/mod", "grid") {
  return unary("utils::mod(poly_float) = x - floor(x)", kUtils, kRounding, [](float x) { return lane0(vital::utils::mod(x)); });
}
ORACLE_CASE("lib/catmull", "grid") {
  Column t = linspace(-0.5, 1.5, kGrid), w0(kGrid), w1(kGrid), w2(kGrid), w3(kGrid);
  for (int i = 0; i < kGrid; i++) {
    vital::matrix m = vital::utils::getCatmullInterpolationMatrix(t[i]);
    w0[i] = m.row0[0], w1[i] = m.row1[0], w2[i] = m.row2[0], w3[i] = m.row3[0];
  }
  return grid("utils::getCatmullInterpolationMatrix(t): the four weights", kUtils, {t, w0, w1, w2, w3});
}
ORACLE_CASE("lib/polynomial", "grid") {
  Column t = linspace(-0.5, 1.5, kGrid), w0(kGrid), w1(kGrid), w2(kGrid), w3(kGrid);
  for (int i = 0; i < kGrid; i++) {
    vital::matrix m = vital::utils::getPolynomialInterpolationMatrix(t[i]);
    w0[i] = m.row0[0], w1[i] = m.row1[0], w2[i] = m.row2[0], w3[i] = m.row3[0];
  }
  return grid("utils::getPolynomialInterpolationMatrix(t): the four weights", kUtils, {t, w0, w1, w2, w3});
}

// utils (libm per lane)
ORACLE_CASE("lib/sqrt", "grid") {
  return unary("utils::sqrt", kUtils, concat(linspace(0, 4, 1024), logRandom(61, -60, 60, 1024)),
               [](float x) { return lane0(vital::utils::sqrt(x)); });
}
ORACLE_CASE("lib/sin", "grid") {
  return unary("utils::sin = sinf per lane", kUtils, linspace(-10, 10, kGrid), [](float x) { return lane0(vital::utils::sin(x)); });
}
ORACLE_CASE("lib/cos", "grid") {
  return unary("utils::cos = cosf per lane", kUtils, linspace(-10, 10, kGrid), [](float x) { return lane0(vital::utils::cos(x)); });
}
ORACLE_CASE("lib/tan", "grid") {
  return unary("utils::tan = tanf per lane", kUtils, linspace(-1.55, 1.55, kGrid), [](float x) { return lane0(vital::utils::tan(x)); });
}
ORACLE_CASE("lib/pow", "grid") {
  return binary("utils::pow = powf per lane", kUtils, logRandom(71, -10, 10), random(72, -4, 4),
                [](float b, float e) { return lane0(vital::utils::pow(b, e)); });
}
ORACLE_CASE("lib/db_to_magnitude", "grid") {
  return unary("utils::dbToMagnitude = powf(10, dB / 20)", kUtils, linspace(-120, 120, kGrid),
               [](float x) { return lane0(vital::utils::dbToMagnitude(poly_float(x))); });
}
ORACLE_CASE("lib/cents_to_ratio", "grid") {
  return unary("utils::centsToRatio = powf(2, cents / 1200)", kUtils, linspace(-4800, 4800, kGrid),
               [](float x) { return lane0(vital::utils::centsToRatio(poly_float(x))); });
}
ORACLE_CASE("lib/midi_note_to_frequency", "grid") {
  return unary("utils::midiNoteToFrequency", kUtils, linspace(-20, 160, kGrid),
               [](float x) { return lane0(vital::utils::midiNoteToFrequency(poly_float(x))); });
}
ORACLE_CASE("lib/frequency_to_midi_note", "grid") {
  return unary("utils::frequencyToMidiNote", kUtils, logRandom(81, 0, 15),
               [](float x) { return lane0(vital::utils::frequencyToMidiNote(poly_float(x))); });
}
ORACLE_CASE("lib/next_power_of_two", "grid") {
  Column x;
  for (int k = 0; k <= 24; k++)
    for (double v : {std::ldexp(1.0, k) - 1, std::ldexp(1.0, k), std::ldexp(1.0, k) + 1})
      if (v >= 1) x.push_back((float)v);
  for (float v : linspace(1, 300000, 1000)) x.push_back(std::round(v));
  return unary("utils::nextPowerOfTwo(size), computed in float through logf and powf", kUtils, x,
               [](float v) { return (float)vital::utils::nextPowerOfTwo(v); });
}

// futils
ORACLE_CASE("lib/exp2", "grid") {
  return unary("futils::exp2(poly_float)", kFutils, concat(linspace(-126, 127, kGrid - 512), roundingPoints(-64, 64)),
               [](float x) { return lane0(vital::futils::exp2(poly_float(x))); });
}
ORACLE_CASE("lib/log2", "grid") {
  return unary("futils::log2(poly_float) for positive normal floats", kFutils,
               concat(logRandom(91, -100, 100, kGrid - 512), linspace(1, 2, 512)),
               [](float x) { return lane0(vital::futils::log2(poly_float(x))); });
}
ORACLE_CASE("lib/exp", "grid") {
  return unary("futils::exp(poly_float) = exp2(x * 1.44269504089)", kFutils, linspace(-87, 88, kGrid),
               [](float x) { return lane0(vital::futils::exp(poly_float(x))); });
}
ORACLE_CASE("lib/fast_pow", "grid") {
  Column base = concat(Column(512, 2.0f), logRandom(101, -10, 10, kGrid - 512));
  return binary("futils::pow(base, exponent) = exp2(log2(base) * exponent); the first 512 with base 2", kFutils, base,
                random(102, -8, 8), [](float b, float e) { return lane0(vital::futils::pow(poly_float(b), poly_float(e))); });
}
ORACLE_CASE("lib/midi_offset_to_ratio", "grid") {
  return unary("futils::midiOffsetToRatio(semitones)", kFutils, linspace(-1200, 1200, kGrid),
               [](float x) { return lane0(vital::futils::midiOffsetToRatio(poly_float(x))); });
}
ORACLE_CASE("lib/fast_db_to_magnitude", "grid") {
  return unary("futils::dbToMagnitude(poly_float) = exp2(dB / 6.02059991329)", kFutils, linspace(-600, 600, kGrid),
               [](float x) { return lane0(vital::futils::dbToMagnitude(poly_float(x))); });
}
const Column kSaturation = concat(linspace(-20, 20, kGrid - 512), linspace(-1, 1, 512));
ORACLE_CASE("lib/quick_tanh", "grid") {
  return unary("futils::quickTanh(poly_float)", kFutils, kSaturation, [](float x) { return lane0(vital::futils::quickTanh(poly_float(x))); });
}
ORACLE_CASE("lib/tanh", "grid") {
  return unary("futils::tanh(poly_float)", kFutils, kSaturation, [](float x) { return lane0(vital::futils::tanh(poly_float(x))); });
}
ORACLE_CASE("lib/hard_tanh", "grid") {
  return unary("futils::hardTanh(poly_float)", kFutils, kSaturation, [](float x) { return lane0(vital::futils::hardTanh(poly_float(x))); });
}
ORACLE_CASE("lib/algebraic_sat", "grid") {
  return unary("futils::algebraicSat(poly_float)", kFutils, kSaturation,
               [](float x) { return lane0(vital::futils::algebraicSat(poly_float(x))); });
}
ORACLE_CASE("lib/fast_sin", "grid") {
  return unary("futils::sin(poly_float), phase in [-0.5, 0.5]", kFutils, linspace(-0.6, 0.6, kGrid),
               [](float x) { return lane0(vital::futils::sin(poly_float(x))); });
}
ORACLE_CASE("lib/sin1", "grid") {
  return unary("futils::sin1(poly_float), phase in [0, 1]", kFutils, linspace(-0.1, 1.1, kGrid),
               [](float x) { return lane0(vital::futils::sin1(poly_float(x))); });
}
ORACLE_CASE("lib/equal_power_fade", "grid") {
  return unary("futils::equalPowerFade(poly_float)", kFutils, linspace(-0.1, 1.1, kGrid),
               [](float x) { return lane0(vital::futils::equalPowerFade(poly_float(x))); });
}
ORACLE_CASE("lib/equal_power_fade_inverse", "grid") {
  return unary("futils::equalPowerFadeInverse(poly_float)", kFutils, linspace(-0.1, 1.1, kGrid),
               [](float x) { return lane0(vital::futils::equalPowerFadeInverse(poly_float(x))); });
}
ORACLE_CASE("lib/pan_amplitude", "grid") {
  Column pan = linspace(-1.1, 1.1, kGrid), left(kGrid), right(kGrid);
  for (int i = 0; i < kGrid; i++) {
    poly_float g = vital::futils::panAmplitude(pan[i]);
    left[i] = g[0], right[i] = g[1];
  }
  return grid("futils::panAmplitude(pan): left lane, then right lane", kFutils, {pan, left, right});
}
ORACLE_CASE("lib/sin_interpolate", "grid") {
  return ternary("futils::sinInterpolate(from, to, t)", kFutils, random(111, -2, 2), random(112, -2, 2), random(113, 0, 1),
                 [](float a, float b, float t) { return lane0(vital::futils::sinInterpolate(a, b, t)); });
}
ORACLE_CASE("lib/power_scale", "grid") {
  // The second half crosses the |power| < 0.005 threshold, where the value passes unchanged; power 0 is included.
  Column power = concat(random(121, -20, 20, kGrid / 2), linspace(-0.01, 0.01, kGrid / 2));
  return binary("futils::powerScale(value, power), poly_float overload", kFutils, random(122, 0, 1), power,
                [](float v, float p) { return lane0(vital::futils::powerScale(poly_float(v), poly_float(p))); });
}

// lookups and filters
ORACLE_CASE("lib/one_pole_filter_coefficient", "grid") {
  // The x of every entry of SynthFilter's 2048-point table: (i - 1) / (resolution - 1), i = 0 .. resolution + 3.
  Column x(2052);
  for (int i = 0; i < 2052; i++) x[i] = ((float)i - 1.0f) / (2048 - 1.0f);
  return unary("SynthFilter::computeOnePoleFilterCoefficient at the table's own points (std::tan of float)",
               {"src/synthesis/filters/synth_filter.h"}, x,
               [](float r) { return vital::SynthFilter::computeOnePoleFilterCoefficient(r); });
}
ORACLE_CASE("lib/coefficient_lookup", "grid") {
  Column x = concat(concat(linspace(0, 1, kGrid - 512), random(131, 0, 0.05, 496)), linspace(-0.01, 0, 16));
  return unary("SynthFilter::coefficient_lookup_.cubicLookup(ratio); the last 16 lie below 0", {"src/synthesis/filters/synth_filter.h",
               "src/synthesis/filters/synth_filter.cpp", "src/synthesis/lookups/lookup_table.h"}, x,
               [](float r) { return lane0(vital::SynthFilter::getCoefficientLookup()->cubicLookup(r)); });
}
ORACLE_CASE("lib/one_pole_coefficient", "grid") {
  return unary("OnePoleFilter<>::computeCoefficient(cutoff Hz, 48000)", {"src/synthesis/filters/one_pole_filter.h"},
               concat(linspace(0, 24000, kGrid / 2), logRandom(141, 0, 15, kGrid / 2)),
               [](float hz) { return lane0(vital::OnePoleFilter<>::computeCoefficient(hz, kSampleRate)); });
}

namespace {
// A processor with SynthFilter's inputs, so FilterState::loadSettings can read them.
struct FilterInputs : vital::Processor {
  FilterInputs() : vital::Processor(vital::SynthFilter::kNumInputs, 1) {}
  vital::Processor* clone() const override { return nullptr; }
  void process(int) override {}
};
}  // namespace

ORACLE_CASE("lib/filter_state", "grid") {
  Column drive = linspace(-6, 42, kGrid), blend = linspace(-0.5, 2.5, kGrid), style = linspace(-0.5, 6.9, kGrid);
  Column out_drive(kGrid), out_percent(kGrid), out_blend(kGrid), out_style(kGrid);
  FilterInputs inputs;
  std::vector<std::unique_ptr<vital::Value>> values;
  for (int i = 0; i < vital::SynthFilter::kNumInputs; i++) {
    values.push_back(std::make_unique<vital::Value>(0.0f));
    inputs.plug(values.back().get(), i);
  }
  vital::SynthFilter::FilterState state;
  for (int i = 0; i < kGrid; i++) {
    values[vital::SynthFilter::kDriveGain]->set(drive[i]);
    values[vital::SynthFilter::kPassBlend]->set(blend[i]);
    values[vital::SynthFilter::kStyle]->set(style[i]);
    state.loadSettings(&inputs);
    out_drive[i] = state.drive[0], out_percent[i] = state.drive_percent[0], out_blend[i] = state.pass_blend[0];
    out_style[i] = (float)state.style;
  }
  return grid("FilterState::loadSettings: drive dB in, drive and drive_percent out; pass blend in and out; style in and out",
              {"src/synthesis/filters/synth_filter.h", "src/synthesis/filters/synth_filter.cpp"},
              {drive, out_drive, out_percent, blend, out_blend, style, out_style});
}

static Recording onePole(float cutoff) {
  const Channels& noise = signal("noise");
  poly_float coefficient = vital::OnePoleFilter<>::computeCoefficient(cutoff, kSampleRate);
  vital::OnePoleFilter<> basic;
  vital::OnePoleFilter<vital::futils::quickTanh> saturated;
  Column a(kFrames), b(kFrames);
  for (int i = 0; i < kFrames; i++) {
    a[i] = basic.tickBasic(noise.left[i], coefficient)[0];
    b[i] = saturated.tick(4.0f * noise.left[i], coefficient)[0];
  }
  Recording r = grid("OnePoleFilter: tickBasic(noise left), then OnePoleFilter<quickTanh>::tick(4 * noise left), "
                     "coefficient = computeCoefficient(cutoff, 48000)",
                     {"src/synthesis/filters/one_pole_filter.h"}, {a, b});
  r.run.input = "noise";
  r.run.params = {{"cutoff", cutoff}, {"coefficient", coefficient[0]}};
  return r;
}
ORACLE_CASE("lib/one_pole", "1000hz") { return onePole(1000.0f); }
ORACLE_CASE("lib/one_pole", "12000hz") { return onePole(12000.0f); }

ORACLE_CASE("lib/memory", "noise") {
  // Every frame pushes the left noise sample, then reads one past value spread over [2, max period] (golden ratio).
  const Channels& noise = signal("noise");
  vital::Memory memory(1000);
  float max_period = (float)memory.getMaxPeriod();
  Column past(kFrames), out(kFrames);
  for (int i = 0; i < kFrames; i++) {
    memory.push(noise.left[i]);
    double u = std::fmod(i * 0.6180339887498949, 1.0);
    past[i] = (float)(2.0 + (max_period - 2.0) * u);
    if (i % 64 == 0) past[i] = (float)(2 + i / 64 % 16);  // whole numbers of samples too
    out[i] = memory.get(past[i])[0];
  }
  Recording r = grid("Memory(1000) (1024 samples): push(noise left), then get(past); past in channel 0",
                     {"src/synthesis/lookups/memory.h"}, {past, out});
  r.run.input = "noise";
  r.run.params = {{"size", 1000}};
  return r;
}

ORACLE_CASE("lib/memory", "clear_read") {
  // Pushes 2,000 samples (the buffer wraps), reads 200 ending 5 before the newest, clears 50, reads 200 again, then
  // get(past) for past from 2 to 51.75 in quarter steps, partly inside the cleared range.
  const Channels& noise = signal("noise");
  vital::Memory memory(1000);
  for (int i = 0; i < 2000; i++) memory.push(noise.left[i]);
  Column before(200), after(200), past(200), out(200);
  memory.readSamples(before.data(), 200, 5, 0);
  memory.clearMemory(50, vital::constants::kFullMask);
  memory.readSamples(after.data(), 200, 0, 0);
  for (int i = 0; i < 200; i++) {
    past[i] = 2.0f + 0.25f * i;
    out[i] = memory.get(past[i])[0];
  }
  Recording r = grid("Memory(1000): 2,000 pushes of noise left; readSamples(200, offset 5); clearMemory(50); "
                     "readSamples(200, offset 0); then past and get(past)",
                     {"src/synthesis/lookups/memory.h"}, {before, after, past, out});
  r.run.input = "noise";
  r.run.params = {{"size", 1000}, {"pushes", 2000}, {"readOffset", 5}, {"clear", 50}};
  return r;
}
