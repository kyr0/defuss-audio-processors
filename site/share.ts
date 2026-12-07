/** The footer's SHARE (requested 2026-12-07): how long the playing modules took to process the last BUFFER of audio,
 * and that time's share of the BUFFER. Live, the processors count their time on the audio thread (Control.busy, in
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

/** Processing per `windowMs` of audio from the samples (oldest first), measured over the newest samples that span
 * the window, or all of them while they span less: { ms spent per window, share of the window }. Null until two samples
 * span some audio. */
export function windowShare(samples: readonly Load[], windowMs: number, sampleRate: number): { ms: number; share: number } | null {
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
  return { ms: share * windowMs, share };
}

/** A render: the whole render's time against the audio it made, per `windowMs`. */
export function renderShare(rendered: Load, windowMs: number, sampleRate: number): { ms: number; share: number } | null {
  if (!(rendered.frames > 0)) return null;
  const share = rendered.ms / ((rendered.frames / sampleRate) * 1000);
  return { ms: share * windowMs, share };
}

/** "2.0 ms (6.2%)": milliseconds, microseconds below 1 ms, nanoseconds below 1 µs; two decimals below 1%. */
export function formatShare({ ms, share }: { ms: number; share: number }): string {
  const fixed = (v: number) => v.toFixed(v < 10 ? 1 : 0);
  const time = ms >= 1 ? `${fixed(ms)} ms` : ms >= 1e-3 ? `${fixed(ms * 1e3)} µs` : `${(ms * 1e6).toFixed(0)} ns`;
  const pct = share * 100;
  return `${time} (${pct.toFixed(pct < 1 ? 2 : 1)}%)`;
}

/** Drops the samples older than the longest window needs, keeping one that spans it. */
export function trim(samples: Load[], sampleRate: number): void {
  const keep = ((BUFFERS.at(-1)! / 1000) * sampleRate) * 1.05, last = samples.at(-1);
  while (last && samples.length > 2 && last.frames - samples[1]!.frames >= keep) samples.shift();
}
