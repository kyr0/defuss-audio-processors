/** The footer's PEAK SHARE (requested 2026-12-07): the most processing time any BUFFER of audio took since the demo
 * started, and that time's share of the BUFFER. A peak rather than the latest BUFFER (requested 2026-12-07): the
 * latest one flipped between readings every frame; the peak holds the worst outcome steady, and only BUFFERs the
 * counters fully span count, so a short start never inflates it. Live, the processors count their time on the audio thread (Control.busy, in
 * whole milliseconds that average out); a render counts the whole render against the audio it made.
 * Why a window over counted ticks rather than a time per render quantum: the worklet has no clock finer than 1 ms, and
 * one quantum takes microseconds.
 * VERIFIED: on 2026-12-07 in Chromium (Playwright), multiband_compressor read 18 ms (0.22%) live over 8192 ms and 0.27%
 * rendered; over 32 ms it mostly read 0, as one tick lands in so short a window only now and then.
 * tests/site/share.test.ts checks the choices against the page, both shares and the readout, and e2e/docs.ts reads
 * SHARE while a live module plays. */

/** Cumulative processing time and the audio frames it covers, sampled once per animation frame. */
export interface Load {
  ms: number;
  frames: number;
}

/** The BUFFER choices in milliseconds, and the default. */
export const BUFFERS = [8, 16, 32, 64, 128, 256, 512, 1024, 2048, 4096, 8192] as const;
export const DEFAULT_BUFFER = 32;

/** A share of a BUFFER: the milliseconds spent per BUFFER and their share of it; `full` when the samples spanned the
 * whole BUFFER. */
export interface Share {
  ms: number;
  share: number;
  full?: boolean;
}

/** Processing per `windowMs` of audio from the samples (oldest first), measured over the newest samples that span
 * the window, or all of them while they span less (then not `full`). Null until two samples span some audio. */
export function windowShare(samples: readonly Load[], windowMs: number, sampleRate: number): Share | null {
  const last = samples.at(-1);
  if (!last) return null;
  const want = (windowMs / 1000) * sampleRate;
  let first = last;
  for (let i = samples.length - 2; i >= 0; i--) {
    first = samples[i]!;
    if (last.frames - first.frames >= want) break;
  }
  const span = last.frames - first.frames;
  if (span <= 0) return null;
  const share = (last.ms - first.ms) / ((span / sampleRate) * 1000);
  return { ms: share * windowMs, share, full: span >= want };
}

/** The held peak after `next`: the higher share of the two; a window the samples did not fully span is not counted. */
export function holdPeak(held: Share | null, next: Share | null): Share | null {
  if (!next || next.full === false) return held;
  return !held || next.share > held.share ? next : held;
}

/** A render: the whole render's time against the audio it made, per `windowMs`. */
export function renderShare(rendered: Load, windowMs: number, sampleRate: number): Share | null {
  if (!(rendered.frames > 0)) return null;
  const share = rendered.ms / ((rendered.frames / sampleRate) * 1000);
  return { ms: share * windowMs, share };
}

/** "2 ms (6.25%)": a whole number of ms, of µs below 1 ms or of ns below 1 µs, and the percentage always with two
 * decimals (requested 2026-12-07), so the readout keeps its form while the numbers change. */
export function formatShare({ ms, share }: Share): string {
  const time = ms >= 1 ? `${Math.round(ms)} ms` : ms >= 1e-3 ? `${Math.round(ms * 1e3)} µs` : `${Math.round(ms * 1e6)} ns`;
  return `${time} (${(share * 100).toFixed(2)}%)`;
}

/** Drops the samples older than the longest window needs, keeping one that spans it. */
export function trim(samples: Load[], sampleRate: number): void {
  const keep = ((BUFFERS.at(-1)! / 1000) * sampleRate) * 1.05, last = samples.at(-1);
  while (last && samples.length > 2 && last.frames - samples[1]!.frames >= keep) samples.shift();
}
