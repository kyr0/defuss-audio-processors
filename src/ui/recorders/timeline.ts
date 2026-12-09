/** The time axis of a recorder's charts (plans/2026-12-09_17-05_recorders.md R3, R4, R10): which seconds a chart
 * shows, how a zoom or a pan moves them, and the ruler's ticks. Pure, so both charts of both recorders share it.
 * A view is its left edge and its seconds per CSS pixel. Zooming in stops at `min` per pixel (the sample recorder's
 * is 1/20 of a sample, so single samples stand 20 pixels apart; the MIDI recorder's half a millisecond, a short note
 * a finger wide), zooming out at the whole take across the chart, never past it.
 * VERIFIED: tests/ui/recorder-timeline.test.ts. */

export interface TimeView {
  /** Seconds at the chart's left edge. */
  start: number;
  /** Seconds per CSS pixel. */
  perPx: number;
}

export interface Limits {
  /** Seconds per pixel at the deepest zoom. */
  min: number;
  /** The take's length in seconds: zooming out stops when it fills the chart. */
  duration: number;
}

/** Seconds per pixel at which `duration` (at least 1 s, so a fresh take does not start zoomed in) fills `width`. */
export const fitPerPx = (duration: number, width: number): number => Math.max(duration, 1) / Math.max(1, width);

/** The whole take across the chart. */
export const fit = (l: Limits, width: number): TimeView => ({ start: 0, perPx: Math.max(l.min, fitPerPx(l.duration, width)) });

/** A view kept inside the take: its zoom within the limits, its left edge between 0 and the take's end less the
 * chart's width. */
export function clampView(v: TimeView, l: Limits, width: number): TimeView {
  const perPx = Math.min(fitPerPx(l.duration, width), Math.max(l.min, v.perPx));
  return { perPx, start: Math.min(Math.max(0, l.duration - width * perPx), Math.max(0, v.start)) };
}

/** Zooms by `factor` (below 1 zooms in) keeping the time at pixel `anchor` where it is. */
export function zoomAt(v: TimeView, factor: number, anchor: number, l: Limits, width: number): TimeView {
  const t = v.start + anchor * v.perPx, perPx = Math.min(fitPerPx(l.duration, width), Math.max(l.min, v.perPx * factor));
  return clampView({ perPx, start: t - anchor * perPx }, l, width);
}

/** The view that follows a growing take: the newest second at the right edge, the past to its left. */
export function follow(v: TimeView, l: Limits, width: number): TimeView {
  const perPx = Math.min(fitPerPx(l.duration, width), Math.max(l.min, v.perPx));
  return { perPx, start: Math.max(0, l.duration - width * perPx) };
}

/** Seconds at pixel `x`, and the pixel of second `t`. */
export const timeAt = (v: TimeView, x: number): number => v.start + x * v.perPx;
export const xOf = (v: TimeView, t: number): number => (t - v.start) / v.perPx;

const STEPS = [1e-5, 2e-5, 5e-5, 1e-4, 2e-4, 5e-4, 1e-3, 2e-3, 5e-3, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600];

/** The ruler's labelled ticks: the smallest step of 1, 2 or 5 (or minutes) that keeps `gap` pixels between labels,
 * and every multiple of it in view. */
export function ticks(v: TimeView, width: number, gap = 72): { step: number; at: number[] } {
  const step = STEPS.find((s) => s / v.perPx >= gap) ?? 3600;
  const at: number[] = [];
  for (let t = Math.ceil(v.start / step) * step; t <= v.start + width * v.perPx; t += step) at.push(Number(t.toFixed(9)));
  return { step, at };
}

/** A tick's label for its step: "1:05" past a minute, "2 s", "0.5 s" (steps of a tenth and more), "1.6592 s" (a fine
 * step past a second), "250 ms", "12.5 ms", "40 µs". */
export function label(t: number, step: number): string {
  if (step >= 1 && t >= 60) return `${Math.floor(t / 60)}:${String(Math.round(t % 60)).padStart(2, '0')}`;
  if (step >= 1) return `${t} s`;
  if (t >= 1 || step >= 0.1) return `${t.toFixed(Math.ceil(-Math.log10(step) - 1e-9))} s`;
  if (step >= 1e-3) return `${Number((t * 1000).toFixed(step >= 0.01 ? 0 : 1))} ms`;
  return `${Number((t * 1e6).toFixed(0))} µs`;
}
