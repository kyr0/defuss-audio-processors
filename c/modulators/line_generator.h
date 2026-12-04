/* The shape of an LFO, ported from Vital (vendor/vital/src/common/line_generator.cpp, LineGenerator, Copyright
   2013-2019 Matt Tytel, GPL-3.0-or-later). A shape is up to 100 points (x, y) in [0, 1] x [0, 1] with x not
   decreasing, joined left to right by curves: from point i to point i + 1 the curve is powerScale(t, power[i]) of
   the linear t (power 0 is a straight line, a positive power starts slowly and ends fast, a negative one the
   reverse), optionally eased by a half sine first (`smooth`). render() samples it into 2048 values plus three guard
   values for cubic interpolation; synth_lfo.h reads that table. Vital stores 1 - y, so a point at y = 1 is the
   LFO's 0 and y = 0 its 1; the table holds the LFO's values directly.

   This is a private helper of the modulators group, not a processor: no Wasm module, no parameters. Only what the
   LFO needs is ported: the six default shapes, render() and the point table. Vital's JSON state, point editing
   helpers (add, remove, flip) and its direct, table-free evaluation are left out. `loop` is kept because render()
   depends on it; Vital's LFOs leave it off (synth_voice_handler.cpp: setLoop(false)).

   Arithmetic follows Vital's in order and rounding: render() calls futils::powerScale with floats, which is the
   mono_float overload (threshold 0.01, not the poly_float one's 0.005), and the smooth easing calls sinf, so a smooth
   shape differs from Vital's by musl's sinf against Apple's (1 ULP in the easing).
   VERIFIED: tests/modulators/synth_lfo.test.ts matches Vital's LFO output on every default shape and on custom
   shapes with powers, bit for bit except the smooth ones (within 2e-7). */
#ifndef DAP_LINE_GENERATOR_H
#define DAP_LINE_GENERATOR_H

#include "../vital/futils.h"

#define DAP_LINE_GENERATOR_MAX_POINTS 100u
#define DAP_LINE_GENERATOR_RESOLUTION 2048u
#define DAP_LINE_GENERATOR_EXTRA 3u

/* The default shapes, in the order of LineGenerator's init functions. */
enum {
  DAP_LINE_LINEAR = 0,
  DAP_LINE_TRIANGLE = 1,
  DAP_LINE_SQUARE = 2,
  DAP_LINE_SIN = 3,
  DAP_LINE_SAW_UP = 4,
  DAP_LINE_SAW_DOWN = 5,
  DAP_LINE_SHAPES = 6
};

typedef struct {
  float x[DAP_LINE_GENERATOR_MAX_POINTS], y[DAP_LINE_GENERATOR_MAX_POINTS], power[DAP_LINE_GENERATOR_MAX_POINTS];
  uint32_t count; /* points in use, 1 to 100 */
  uint32_t smooth, loop;
  /* buffer[0] and the last two are guard values; buffer[i + 1] is the shape at x = i / 2047 */
  float buffer[DAP_LINE_GENERATOR_RESOLUTION + DAP_LINE_GENERATOR_EXTRA];
} dap_line_generator;

/* futils::powerScale(mono_float, mono_float). */
DAP_INLINE float dap_line_power_scale(float value, float power) {
  if (fabsf(power) < 0.01f) return value;
  float numerator = dap_vital_f_exp(power * value) - 1.0f;
  float denominator = dap_vital_f_exp(power) - 1.0f;
  return numerator / denominator;
}

/* LineGenerator::smoothTransition: a half sine from 0 to 1. */
DAP_INLINE float dap_line_smooth_transition(float t) { return 0.5f * sinf((t - 0.5f) * DAP_VITAL_PI) + 0.5f; }

/* LineGenerator::render(). */
DAP_INLINE void dap_line_generator_render(dap_line_generator *g) {
  const uint32_t n = g->count, resolution = DAP_LINE_GENERATOR_RESOLUTION;
  uint32_t point_index = 0;
  float last_x = g->x[0], last_y = g->y[0], current_power = 0.0f;
  float current_x = g->x[0], current_y = g->y[0];
  if (g->loop) {
    last_x = g->x[n - 1] - 1.0f;
    last_y = g->y[n - 1];
    current_power = g->power[n - 1];
  }
  for (uint32_t i = 0; i < resolution; i++) {
    float x = (float)i / ((float)resolution - 1.0f);
    float t = 1.0f;
    if (current_x > last_x) t = (x - last_x) / (current_x - last_x);
    if (g->smooth) t = dap_line_smooth_transition(t);
    /* utils::clamp(mono_float) is fmin(max, fmax(value, min)); the values are never NaN here */
    t = dap_vital_clamp(dap_line_power_scale(t, current_power), 0.0f, 1.0f);
    float y = last_y + t * (current_y - last_y);
    g->buffer[i + 1] = 1.0f - y;

    while (x > current_x && point_index < n) {
      current_power = g->power[point_index % n];
      point_index++;
      last_x = current_x;
      last_y = current_y;
      current_x = g->x[point_index % n];
      current_y = g->y[point_index % n];
      if (point_index >= n) {
        current_x += 1.0f;
        break;
      }
    }
  }
  if (g->loop) {
    g->buffer[0] = g->buffer[resolution];
    g->buffer[resolution + 1] = g->buffer[1];
    g->buffer[resolution + 2] = g->buffer[2];
  } else {
    g->buffer[0] = g->buffer[1];
    g->buffer[resolution + 1] = g->buffer[resolution];
    g->buffer[resolution + 2] = g->buffer[resolution];
  }
}

/* Loads `count` points and powers, then renders. */
DAP_INLINE void dap_line_generator_set(dap_line_generator *g, uint32_t count, const float *x, const float *y,
                                       const float *power, uint32_t smooth) {
  g->count = count;
  for (uint32_t i = 0; i < count; i++) {
    g->x[i] = x[i];
    g->y[i] = y[i];
    g->power[i] = power[i];
  }
  g->smooth = smooth;
  dap_line_generator_render(g);
}

/* LineGenerator::initLinear, initTriangle, initSquare, initSin, initSawUp and initSawDown; all powers 0. */
DAP_INLINE void dap_line_generator_init_shape(dap_line_generator *g, uint32_t shape) {
  static const float zero[5] = { 0.0f, 0.0f, 0.0f, 0.0f, 0.0f };
  static const float linear_x[2] = { 0.0f, 1.0f }, linear_y[2] = { 1.0f, 0.0f };
  static const float triangle_x[3] = { 0.0f, 0.5f, 1.0f }, triangle_y[3] = { 1.0f, 0.0f, 1.0f };
  static const float square_x[5] = { 0.0f, 0.0f, 0.5f, 0.5f, 1.0f }, square_y[5] = { 1.0f, 0.0f, 0.0f, 1.0f, 1.0f };
  static const float saw_up_x[3] = { 0.0f, 1.0f, 1.0f }, saw_up_y[3] = { 1.0f, 0.0f, 1.0f };
  static const float saw_down_x[3] = { 0.0f, 1.0f, 1.0f }, saw_down_y[3] = { 0.0f, 1.0f, 0.0f };
  switch (shape) {
    case DAP_LINE_LINEAR: dap_line_generator_set(g, 2, linear_x, linear_y, zero, 0); break;
    case DAP_LINE_SQUARE: dap_line_generator_set(g, 5, square_x, square_y, zero, 0); break;
    case DAP_LINE_SIN: dap_line_generator_set(g, 3, triangle_x, triangle_y, zero, 1); break;
    case DAP_LINE_SAW_UP: dap_line_generator_set(g, 3, saw_up_x, saw_up_y, zero, 0); break;
    case DAP_LINE_SAW_DOWN: dap_line_generator_set(g, 3, saw_down_x, saw_down_y, zero, 0); break;
    default: dap_line_generator_set(g, 3, triangle_x, triangle_y, zero, 0); break;
  }
}

#endif
