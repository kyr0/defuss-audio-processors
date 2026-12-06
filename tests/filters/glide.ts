/** The values c/lib/smooth.h gives a parameter after a jump, computed as its float arithmetic does (value
 * t + a (v - t), snapped to t within `snap` or once a step no longer changes the float), with
 * a = expf(-1 / (seconds rate)); tests/lib/smooth.test.ts checks smooth.h against its double-precision law. Models of
 * the filters below take their per-sample parameters from here. */
const f = Math.fround;

/** The value of each of `frames` samples, the first one step after the jump from `from` to `to`. */
export function glide(from: number, to: number, seconds: number, snap: number, frames: number, rate = 48_000): Float64Array {
  const a = seconds > 0 ? f(Math.exp(f(-1 / f(f(seconds) * rate)))) : 0, t = f(to);
  const out = new Float64Array(frames);
  let v = f(from);
  for (let i = 0; i < frames; i++) {
    if (v !== t) {
      const next = f(t + f(a * f(v - t)));
      v = Math.abs(next - t) <= f(snap) || next === v ? t : next;
    }
    out[i] = v;
  }
  return out;
}

/** Vital's audio-rate SmoothValue time constant, 1 / (2 pi 5 Hz) (c/lib/smooth.h DAP_SMOOTH_VITAL). */
export const VITAL_SECONDS = 1 / (2 * Math.PI * 5);
