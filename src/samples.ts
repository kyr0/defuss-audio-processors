/** Preparing a recording for sample_source (plans/01-existing-processors-20261210-bfd26955.md A7: "optional trim/loop
 * and equal-gain seam fades at nonzero crossings, source sample-rate metadata"): `prepareSample` cuts it to [start,
 * end) seconds; a loop's end is crossfaded with the audio just before its start, so playing on from the end back to
 * the start continues the signal; a cut that is not a loop fades in and out where its ends are not silent. The fades
 * are equal-gain (linear weights summing to 1), the match for the correlated audio either side of a loop's seam. The
 * recording keeps its sample rate; a host hashes the result (assetHash) to pin it in a rack file.
 * VERIFIED: tests/samples.test.ts. */
import type { Recording } from './engine.ts';

export interface SampleCut {
  /** Seconds (default the whole recording). */
  start?: number;
  end?: number;
  /** Crossfade the loop's seam (default false: fade the ends). */
  loop?: boolean;
  /** The fade, seconds (default 0.005; a loop's is at most the audio before its start). */
  fade?: number;
}

export function prepareSample(recording: Recording, cut: SampleCut = {}): Recording {
  const { sampleRate, channels } = recording, length = channels[0]?.length ?? 0;
  const a = Math.round((cut.start ?? 0) * sampleRate), b = cut.end === undefined ? length : Math.round(cut.end * sampleRate);
  if (!(a >= 0 && b > a && b <= length)) throw new RangeError(`prepareSample: a cut from 0 to ${length / sampleRate} s, its start before its end`);
  let fade = Math.max(0, Math.round((cut.fade ?? 0.005) * sampleRate));
  if (cut.loop) fade = Math.min(fade, a, b - a);
  else fade = Math.min(fade, (b - a) >> 1);
  const out = channels.map((x) => x.slice(a, b));
  for (const [c, y] of out.entries()) {
    const x = channels[c]!, n = y.length;
    if (cut.loop) {
      // the last `fade` frames become the audio before the start, so frame n - 1 leads into frame 0 as x[a - 1] does
      for (let i = 0; i < fade; i++) {
        const w = (i + 1) / (fade + 1);
        y[n - fade + i] = (1 - w) * y[n - fade + i]! + w * x[a - fade + i]!;
      }
      continue;
    }
    // fades only where an end is not silent
    if (y[0] !== 0) for (let i = 0; i < fade; i++) y[i] = y[i]! * ((i + 1) / (fade + 1));
    if (y[n - 1] !== 0) for (let i = 0; i < fade; i++) y[n - 1 - i] = y[n - 1 - i]! * ((i + 1) / (fade + 1));
  }
  return { sampleRate, channels: out };
}
