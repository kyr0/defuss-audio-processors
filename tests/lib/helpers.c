/* Test-only module: exports the shared helpers of c/lib/ one by one, so tests/lib/helpers.test.ts can run
   them on the grids recorded from Vital (tests/fixtures/vital). Compiled by tests/cc.ts like the processor modules. */
#include "../../c/lib/filter_state.h"
#include "../../c/lib/memory.h"
#include "../../c/lib/one_pole.h"

#define EXPORT(name) __attribute__((export_name(#name)))
/* C names carry a prefix so that sin, floor and friends do not clash with math.h; the export names do not. */
#define UNARY(name, expr) EXPORT(name) float t_##name(float x) { return (expr); }
#define BINARY(name, expr) EXPORT(name) float t_##name(float a, float b) { return (expr); }
#define TERNARY(name, expr) EXPORT(name) float t_##name(float a, float b, float c) { return (expr); }

BINARY(min, dap_lib_min(a, b))
BINARY(max, dap_lib_max(a, b))
TERNARY(clamp, dap_lib_clamp(a, b, c))
TERNARY(interpolate, dap_lib_interpolate(a, b, c))
TERNARY(mul_add, dap_lib_mul_add(a, b, c))
UNARY(to_int, (float)dap_lib_to_int(x))
UNARY(floor, dap_lib_floor(x))
UNARY(ceil, dap_lib_ceil(x))
UNARY(round, dap_lib_round(x))
UNARY(round_to_int, (float)dap_lib_round_to_int(x))
UNARY(mod, dap_lib_mod(x))
UNARY(sqrt, dap_lib_sqrt(x))
UNARY(sin, dap_lib_sin(x))
UNARY(cos, dap_lib_cos(x))
UNARY(tan, dap_lib_tan(x))
BINARY(pow, dap_lib_pow(a, b))
UNARY(db_to_magnitude, dap_lib_db_to_magnitude(x))
UNARY(cents_to_ratio, dap_lib_cents_to_ratio(x))
UNARY(midi_note_to_frequency, dap_lib_midi_note_to_frequency(x))
UNARY(frequency_to_midi_note, dap_lib_frequency_to_midi_note(x))
UNARY(next_power_of_two, (float)dap_lib_next_power_of_two(x))

UNARY(exp2, dap_lib_f_exp2(x))
UNARY(exp_half, dap_lib_f_exp_half(x))
UNARY(log2, dap_lib_f_log2(x))
UNARY(exp, dap_lib_f_exp(x))
BINARY(fast_pow, dap_lib_f_pow(a, b))
UNARY(midi_offset_to_ratio, dap_lib_f_midi_offset_to_ratio(x))
UNARY(fast_db_to_magnitude, dap_lib_f_db_to_magnitude(x))
UNARY(quick_tanh, dap_lib_f_quick_tanh(x))
UNARY(tanh, dap_lib_f_tanh(x))
UNARY(hard_tanh, dap_lib_f_hard_tanh(x))
UNARY(algebraic_sat, dap_lib_f_algebraic_sat(x))
UNARY(fast_sin, dap_lib_f_sin(x))
UNARY(sin1, dap_lib_f_sin1(x))
UNARY(equal_power_fade, dap_lib_f_equal_power_fade(x))
UNARY(equal_power_fade_inverse, dap_lib_f_equal_power_fade_inverse(x))
BINARY(pan_amplitude, dap_lib_f_pan_amplitude(a, b != 0.0f))
TERNARY(sin_interpolate, dap_lib_f_sin_interpolate(a, b, c))
BINARY(power_scale, dap_lib_f_power_scale(a, b))

static float weights[4];
EXPORT(catmull) float catmull(float t, float k) {
  dap_lib_catmull_weights(t, weights);
  return weights[(int)k];
}
EXPORT(polynomial) float polynomial(float t, float k) {
  dap_lib_polynomial_weights(t, weights);
  return weights[(int)k];
}

static float table[DAP_LIB_COEFFICIENT_RESOLUTION + 4];
static dap_lib_lookup lookup;
UNARY(one_pole_filter_coefficient, dap_lib_one_pole_filter_coefficient(x))
EXPORT(coefficient_lookup) float coefficient_lookup(float ratio) {
  if (!lookup.table) dap_lib_coefficient_lookup_init(&lookup, table);
  return dap_lib_coefficient_lookup(&lookup, ratio);
}
BINARY(one_pole_coefficient, dap_lib_one_pole_coefficient(a, b))

/* The same lookup over a table written by the test (Vital's recorded one). */
static float recorded[DAP_LIB_COEFFICIENT_RESOLUTION + 4];
static dap_lib_lookup recorded_lookup;
EXPORT(recorded_ptr) float *recorded_ptr(void) { return recorded; }
EXPORT(recorded_coefficient_lookup) float recorded_coefficient_lookup(float ratio) {
  dap_lib_lookup_init(&recorded_lookup, recorded, DAP_LIB_COEFFICIENT_RESOLUTION, 1.0f);
  return dap_lib_lookup_cubic(&recorded_lookup, ratio);
}

static dap_lib_filter_state state;
EXPORT(filter_state) float filter_state(float drive_db, float pass_blend, float style, float field) {
  dap_lib_filter_state_init(&state);
  dap_lib_filter_state_load(&state, 60.0f, 0, 0.0f, drive_db, 0.0f, style, pass_blend, 0.5f, 0.5f, 0.0f);
  float fields[4] = {state.drive, state.drive_percent, state.pass_blend, (float)state.style};
  return fields[(int)field];
}

/* Array helpers: `in` and `aux` are inputs, `out` the result, up to 4096 frames. */
static float in[4096], aux[4096], out[4096];
EXPORT(in_ptr) float *in_ptr(void) { return in; }
EXPORT(aux_ptr) float *aux_ptr(void) { return aux; }
EXPORT(out_ptr) float *out_ptr(void) { return out; }

/* saturated = 0: tick_basic(in); 1: tick with quick_tanh on gain * in. */
EXPORT(one_pole) void one_pole(float coefficient, float saturated, float gain, int n) {
  dap_lib_one_pole f;
  dap_lib_one_pole_reset(&f);
  for (int i = 0; i < n; i++)
    out[i] = saturated != 0.0f ? dap_lib_one_pole_tick(&f, gain * in[i], coefficient, dap_lib_f_quick_tanh)
                               : dap_lib_one_pole_tick_basic(&f, in[i], coefficient);
}

/* Pushes in[i], then reads get(aux[i]) into out[i]. */
static float memory_buffer[1u << 16];
EXPORT(memory_get) int memory_get(int size, int n) {
  dap_lib_memory m;
  if (dap_lib_memory_floats(size) > sizeof memory_buffer / sizeof *memory_buffer) return -1;
  dap_lib_memory_init(&m, memory_buffer, size);
  for (int i = 0; i < n; i++) {
    dap_lib_memory_push(&m, in[i]);
    out[i] = dap_lib_memory_get(&m, aux[i]);
  }
  return (int)m.size;
}

/* Pushes in[0 .. pushes), reads num samples (offset) into out[0 .. num), clears `clear`, reads num again into
   out[num .. 2 num), then out[2 num + i] = get(aux[i]) for i < num. */
EXPORT(memory_clear_read) void memory_clear_read(int size, int pushes, int num, int offset, int clear) {
  dap_lib_memory m;
  dap_lib_memory_init(&m, memory_buffer, size);
  for (int i = 0; i < pushes; i++) dap_lib_memory_push(&m, in[i]);
  dap_lib_memory_read(&m, out, num, offset);
  dap_lib_memory_clear(&m, clear);
  dap_lib_memory_read(&m, out + num, num, 0);
  for (int i = 0; i < num; i++) out[2 * num + i] = dap_lib_memory_get(&m, aux[i]);
}
