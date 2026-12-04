// Test scenes for the tap detector, from the committed CC0 recordings in tests/fixtures/analysis/tapping/ (provenance in
// RECORDINGS.md there). Derived from defuss-drum-machine's tests/tapping/fixtures.mjs (AGPL-3.0-only there, relicensed
// by its author to GPL-3.0-or-later for this port); the arithmetic is the original's, step for step, so a scene built
// here is the scene the original built, sample for sample. Plain JavaScript, so the reference recorder and the
// evaluation script run it under Node and Bun as well as the Bun tests.
import { readFileSync } from 'node:fs';

export const rate = 24000;
const dir = new URL('../../fixtures/analysis/tapping/', import.meta.url);
/** Annotated contact times (s) per recording, and burst windows for 678902. */
export const marks = JSON.parse(readFileSync(new URL('marks.json', dir), 'utf8'));

/** A fixture recording as float samples (mono PCM16 at 24 kHz, sample / 32768). */
export function wav(id) {
  const b = readFileSync(new URL(`${id}.wav`, dir));
  if (b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WAVE') throw Error('Missing fixture WAV header');
  for (let i = 12; i < b.length; ) {
    const name = b.toString('ascii', i, i + 4), size = b.readUInt32LE(i + 4), d = i + 8;
    if (name === 'fmt ' && (b.readUInt16LE(d) !== 1 || b.readUInt16LE(d + 2) !== 1 || b.readUInt32LE(d + 4) !== rate || b.readUInt16LE(d + 14) !== 16))
      throw Error('Expected mono PCM16 at 24 kHz');
    if (name === 'data') {
      const x = new Float32Array(size / 2);
      for (let n = 0; n < x.length; n++) x[n] = b.readInt16LE(d + 2 * n) / 32768;
      return x;
    }
    i = d + size + (size & 1);
  }
  throw Error('No WAV data');
}

/** Samples from `from` to `to` seconds. */
export function cut(x, from, to) {
  return x.slice(Math.max(0, Math.round(from * rate)), Math.min(x.length, Math.round(to * rate)));
}

/** The LCG the original's scenes draw from: uniform in [0, 1). */
export function rng(seed) {
  return () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
}

export function scaleRms(x, rms) {
  let sum = 0;
  for (const value of x) sum += value * value;
  const gain = rms / Math.sqrt(sum / x.length || 1);
  return x.map((v) => gain * v);
}

/** One strike cut 12 ms before the mark, 150 ms long, faded and normalized to peak 1; `bright` high-passes it at 880 Hz. */
export function grain(x, t, bright = false) {
  const pre = Math.round(0.012 * rate), length = Math.round(0.15 * rate), start = Math.round(t * rate) - pre;
  const y = new Float32Array(length);
  let last = 0, hp = 0;
  const c = Math.exp((-2 * Math.PI * 880) / rate);
  for (let i = 0; i < length; i++) {
    const v = x[start + i] ?? 0;
    hp = c * (hp + v - last);
    last = v;
    y[i] = (bright ? hp : v) * Math.min(1, i / (0.004 * rate), (length - 1 - i) / (0.02 * rate));
  }
  let peak = 0;
  for (const v of y) peak = Math.max(peak, Math.abs(v));
  return y.map((v) => v / (peak || 1));
}

/** Adds `gain` * y into x from `t` seconds on. */
export function add(x, y, t, gain) {
  const base = Math.round(t * rate);
  for (let i = Math.max(0, -base); i < y.length && base + i < x.length; i++) x[base + i] += gain * y[i];
}

/** `duration` seconds of the room recording from `start`, wrapping around its end. */
export function backdrop(room, start, duration) {
  const len = Math.round(duration * rate), out = new Float32Array(len);
  for (let i = 0; i < len; i++) out[i] = room[(Math.round(start * rate) + i) % room.length];
  return out;
}

/** Eight 0.5 s calibration windows: room tone with one strike at 0.18 s, at varied gains. */
export function calibration(room, grains, seed = 10) {
  const rand = rng(seed);
  return Array.from({ length: 8 }, (_, i) => {
    const a = backdrop(room, 2 + rand(), 0.5);
    add(a, grains[i % grains.length], 0.18 - 0.012, [0.075, 0.13, 0.25, 0.1, 0.32, 0.2, 0.047, 0.15][i]);
    return a;
  });
}

/** A composite take: four count-in taps, then `bars` bars of `pattern` (sixteenth steps), with jittered times and gains. */
export function scene(room, grains, bpm, seed, pattern = [0, 3, 6, 8, 11, 14, 15], bars = 3) {
  const rand = rng(seed), period = 60 / bpm, begin = 0.42, capture = begin + 4 * period;
  const duration = capture + bars * 4 * period + 0.25, pcm = backdrop(room, 4 + rand() * 2, duration);
  const times = [], steps = [];
  for (let i = 0; i < 4; i++) {
    times.push(begin + i * period + (rand() - 0.5) * 0.014);
    steps.push(null);
  }
  for (let bar = 0; bar < bars; bar++)
    for (const step of pattern) {
      const k = bar * 16 + step;
      times.push(capture + (k * period) / 4 + (rand() - 0.5) * 0.024);
      steps.push(k);
    }
  for (const time of times) add(pcm, grains[Math.floor(rand() * grains.length)], time - 0.012, 0.055 + rand() * 0.21);
  return { pcm, times, steps, bpm, origin: capture };
}

/** Monotone one-to-one matching of output times to reference times within `tolerance` seconds; among matchings with
 * the most pairs, the one with the least total absolute error. */
export function match(reference, output, tolerance = 0.025) {
  const n = reference.length, m = output.length, dp = Array.from({ length: n + 1 }, () => Array(m + 1));
  for (let i = n; i >= 0; i--)
    for (let j = m; j >= 0; j--) {
      if (i === n || j === m) {
        dp[i][j] = { pairs: 0, loss: 0, dir: 0 };
        continue;
      }
      let best = { ...dp[i + 1][j], dir: 1 };
      const skip = dp[i][j + 1];
      if (skip.pairs > best.pairs || (skip.pairs === best.pairs && skip.loss < best.loss)) best = { ...skip, dir: 2 };
      const e = output[j] - reference[i], both = dp[i + 1][j + 1];
      if (Math.abs(e) <= tolerance && (both.pairs + 1 > best.pairs || (both.pairs + 1 === best.pairs && both.loss + Math.abs(e) < best.loss)))
        best = { pairs: both.pairs + 1, loss: both.loss + Math.abs(e), dir: 3 };
      dp[i][j] = best;
    }
  let i = 0, j = 0;
  const mapped = [];
  while (i < n && j < m) {
    const d = dp[i][j].dir;
    if (d === 1) i++;
    else if (d === 2) j++;
    else {
      mapped.push([i, j]);
      i++;
      j++;
    }
  }
  return { tp: mapped.length, fp: m - mapped.length, fn: n - mapped.length, mapped };
}
