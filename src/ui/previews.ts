/** What a card's shape view draws for modules whose effect shows over time (requested 2026-12-06): each is rendered
 * through the module at the card's settings, so the view is the module, not a model of it.
 * VERIFIED: tests/site/previews.test.ts checks the tape speed against the rate model of c/effects/tape_stop.h and that
 * the transient shaper's view changes the hit's start with attack and its tail with sustain, and the volume shaper's
 * view is its duck at the default settings. */
import type { ParamEvent } from '../spec.ts';
import type { Processor } from '../processor.ts';

/** Every n-th value, so a view gets about `points` of them. */
const thin = (x: Float32Array, points: number) => {
  const step = Math.max(1, Math.floor(x.length / points));
  return x.filter((_, i) => i % step === 0);
};

/** The tape speed (0 stopped, 1 playing) through a stop and a start at the card's settings: a constant input through
 * tape_stop, whose output level follows the tape speed (src/effects/tape_stop.ts), so the output is the speed. The
 * stop starts after 0.1 s, the start 0.2 s after the stop ends; the view ends where the speed is back at 1, before the
 * 20 ms crossfade to the live input, whose equal-power sum of two equal constants would read as more than full speed. */
export async function tapeSpeed(module: Processor, p: Record<string, number>, rate: number, points = 1000): Promise<Float32Array> {
  const lead = 0.1, hold = 0.2, stop = p.stopTime ?? 0.5, start = p.startTime ?? 0.25;
  const frames = Math.round((lead + stop + hold + start) * rate);
  const events = [{ frame: Math.round(lead * rate), param: 'stop', value: 1 }, { frame: Math.round((lead + stop + hold) * rate), param: 'stop', value: 0 }];
  const [y] = await module.render({ sampleRate: rate, input: [new Float32Array(frames).fill(1)], params: { ...p, stop: 0 }, events });
  return thin(y!, points);
}

/** A drum hit's level before and after the transient shaper at the card's settings, in dB of the peak per 5 ms: a
 * noise burst (fixed seed) that rises in 1 ms and decays with a 120 ms time constant, after 50 ms of silence. */
export async function transientHit(module: Processor, p: Record<string, number>, rate: number): Promise<[Float32Array, Float32Array]> {
  const frames = Math.round(0.6 * rate), at = Math.round(0.05 * rate), x = new Float32Array(frames);
  let seed = 22222;
  for (let i = at; i < frames; i++) {
    seed = (seed * 1103515245 + 12345) >>> 0;
    const t = (i - at) / rate;
    x[i] = 0.5 * Math.min(1, t / 0.001) * Math.exp(-t / 0.12) * (seed / 2 ** 31 - 1);
  }
  const [y] = await module.render({ sampleRate: rate, input: [x], params: p });
  const block = Math.round(0.005 * rate);
  const peaks = (s: Float32Array) => Float32Array.from({ length: Math.floor(frames / block) }, (_, k) => {
    let m = 0;
    for (let i = k * block; i < (k + 1) * block; i++) m = Math.max(m, Math.abs(s[i]!));
    return Math.max(-60, 20 * Math.log10(m + 1e-9));
  });
  return [peaks(x), peaks(y!)];
}

/** Two cycles of the volume shaper's gain at the card's settings: a constant input of 1 through the module, so the
 * output is the gain itself, edges, phase and depth included. A cycle is `division` at `bpm`. */
/** The volume shaper's divisions in beats, in the order of its `division` values (1/16 to 4/1, then the triplets). */
export const SHAPER_BEATS = [0.25, 0.5, 1, 2, 4, 8, 16, 1 / 6, 1 / 3, 2 / 3];

export async function shaperCurve(module: Processor, p: Record<string, number>, rate: number, points = 1000, events: readonly ParamEvent[] = []): Promise<Float32Array> {
  const beats = SHAPER_BEATS[Math.round(p.division ?? 2)] ?? 1, cycle = (60 / (p.bpm || 100)) * beats;
  const frames = Math.max(64, Math.round(2 * cycle * rate));
  const [y] = await module.render({ sampleRate: rate, input: [new Float32Array(frames).fill(1)], params: p, events });
  return thin(y!, points);
}
