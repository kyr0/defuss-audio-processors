// The five input recordings of the docs site (docs/audio/*.wav): keys (an FM electric piano playing C, Am, F, G),
// groove (drums and bass at 100 BPM), voice (a sung melody, formant synthesis), plucks (short dry notes with silence
// between, for delays, reverbs and the gate) and song (the dry voice in the center over the keys in stereo, for the
// stereo imager: its mid is mostly the voice, its side only the keys' width). Synthesized here; keys, groove and voice
// are mixed
// through this package's chorus, defuss_reverb's Classic Plate and the limiter and set to -16 LUFS by its loudness meter: the site's inputs are
// made with the processors it demonstrates. Deterministic: seeded noise, no clock, no randomness from the platform.
//
//     bun scripts/docs-audio.ts [outDir]     (default docs/audio; needs `make wasm`)
//
// VERIFIED: two runs on one machine write identical bytes (scripts/build-docs.ts relies on it).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { render as chorus } from '../src/effects/chorus.ts';
import { render as limiter } from '../src/effects/limiter.ts';
import { render as reverb } from '../src/effects/defuss_reverb.ts';
import { render as loudness } from '../src/analysis/loudness_meter.ts';

export const SR = 48000;
const TAU = 2 * Math.PI;
const midiHz = (m: number) => 440 * 2 ** ((m - 69) / 12);

/** mulberry32: a small seeded generator, the same sequence on every platform. */
function random(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** RBJ biquad (Audio EQ Cookbook), direct form I, processed in place. */
function biquad(x: Float32Array, type: 'bandpass' | 'highpass' | 'lowpass', f: number, q: number): Float32Array {
  const w = (TAU * f) / SR, a = Math.sin(w) / (2 * q), c = Math.cos(w);
  const [b0, b1, b2] = type === 'bandpass' ? [a, 0, -a] : type === 'highpass' ? [(1 + c) / 2, -(1 + c), (1 + c) / 2] : [(1 - c) / 2, 1 - c, (1 - c) / 2];
  const a0 = 1 + a, a1 = -2 * c, a2 = 1 - a;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const y = (b0! * x[i]! + b1! * x1 + b2! * x2 - a1 * y1 - a2 * y2) / a0;
    x2 = x1; x1 = x[i]!; y2 = y1; y1 = y;
    x[i] = y;
  }
  return x;
}

const stereo = (seconds: number) => [new Float32Array(Math.round(seconds * SR)), new Float32Array(Math.round(seconds * SR))];

/** Adds `mono` at `at` seconds into both channels with an equal-power pan in [-1, 1]. */
function place(mix: Float32Array[], mono: Float32Array, at: number, gain: number, pan = 0) {
  const start = Math.round(at * SR), l = gain * Math.cos(((pan + 1) * Math.PI) / 4), r = gain * Math.sin(((pan + 1) * Math.PI) / 4);
  for (let i = 0; i < mono.length && start + i < mix[0]!.length; i++) {
    mix[0]![start + i]! += l * mono[i]!;
    mix[1]![start + i]! += r * mono[i]!;
  }
}

/** One electric-piano note: two-operator FM (ratio 1:1, index decaying with time) plus the tine's short bell partial
 * at 14 times the pitch. */
function epNote(midi: number, seconds: number, velocity: number): Float32Array {
  const f = midiHz(midi), out = new Float32Array(Math.round((seconds + 0.6) * SR));
  const decay = 2.2 * Math.max(0.5, 1 - (midi - 48) / 48), index0 = 1.4 * velocity + 0.3;
  for (let i = 0; i < out.length; i++) {
    const t = i / SR, release = t < seconds ? 1 : Math.exp(-(t - seconds) / 0.12);
    const index = index0 * Math.exp(-t / 0.45) + 0.25;
    const amp = Math.min(1, t / 0.003) * Math.exp(-t / decay) * release;
    const tine = 14 * f < 16000 ? 0.07 * velocity * Math.exp(-t / 0.04) * Math.sin(TAU * 14 * f * t) : 0;
    out[i] = velocity * amp * Math.sin(TAU * f * t + index * Math.sin(TAU * f * t)) + tine * release;
  }
  return out;
}

/** C, Am, F, G (2.4 s each, struck on beats 1 and 3), voiced over their roots: the chord card's demo. */
export function keys(): Float32Array[] {
  const chordTime = 2.4, mix = stereo(4 * chordTime + 1.4);
  const chords = [[48, 64, 67, 72, 76], [45, 60, 64, 69, 72], [41, 57, 60, 65, 69], [43, 59, 62, 67, 71]];
  chords.forEach((notes, k) => {
    for (const [offset, velocity, length] of [[0, 0.85, 1.15], [1.2, 0.6, 1.1]] as const)
      for (const m of notes) place(mix, epNote(m, length, velocity * (m < 50 ? 1 : 0.7)), k * chordTime + offset + (m - 40) * 0.002, 0.16, (m - 60) / 30);
  });
  // A slow auto-pan, the electric piano's tremolo.
  for (let i = 0; i < mix[0]!.length; i++) {
    const p = 0.12 * Math.sin((TAU * 4.2 * i) / SR);
    mix[0]![i]! *= 1 - p;
    mix[1]![i]! *= 1 + p;
  }
  return mix;
}

/** Fades the last 30 ms of a one-shot with a half cosine. VERIFIED (2026-12-07, the tape_stop unit's probe of
 * groove.wav): the kick, cut at 0.5 s at 10% of its level, and the bass notes, cut 50 ms after their release at 8%,
 * ended in a step, 17 clicks in the four bars that every module played through; with the fade none is left. It calls no
 * rnd(), so the noise sequence stays the same. */
function fadeEnd(out: Float32Array, seconds = 0.03): Float32Array {
  const n = Math.round(seconds * SR);
  for (let j = 0; j < n; j++) out[out.length - 1 - j]! *= 0.5 - 0.5 * Math.cos((Math.PI * (j + 0.5)) / n);
  return out;
}

/** Drums and bass at 100 BPM, four bars. */
export function groove(): Float32Array[] {
  const beat = 0.6, bars = 4, mix = stereo(bars * 4 * beat + 1), rnd = random(7);
  const noise = (seconds: number) => Float32Array.from({ length: Math.round(seconds * SR) }, () => 2 * rnd() - 1);
  const kick = () => {
    const out = new Float32Array(Math.round(0.5 * SR));
    let phase = 0;
    for (let i = 0; i < out.length; i++) {
      const t = i / SR;
      phase += (TAU * (46 + 120 * Math.exp(-t / 0.028))) / SR;
      out[i] = Math.tanh(1.6 * Math.sin(phase) * Math.exp(-t / 0.22)) + (i < 96 ? 0.5 * (rnd() - 0.5) * (1 - i / 96) : 0);
    }
    return fadeEnd(out);
  };
  const snare = () => {
    const body = noise(0.3);
    biquad(body, 'bandpass', 3200, 0.7);
    for (let i = 0; i < body.length; i++) {
      const t = i / SR;
      body[i] = 1.3 * body[i]! * Math.exp(-t / 0.11) + 0.55 * Math.sin(TAU * 185 * t) * Math.exp(-t / 0.07);
    }
    return body;
  };
  const hat = (length: number) => {
    const out = biquad(biquad(noise(length * 4), 'highpass', 7000, 0.7), 'bandpass', 10500, 1.2);
    for (let i = 0; i < out.length; i++) out[i]! *= 1.6 * Math.exp(-i / SR / length);
    return out;
  };
  const bass = (midi: number, seconds: number) => {
    const f = midiHz(midi), out = new Float32Array(Math.round((seconds + 0.05) * SR));
    for (let i = 0; i < out.length; i++) {
      const t = i / SR, env = Math.min(1, t / 0.004) * (t < seconds ? Math.exp(-t / 0.9) : Math.exp(-seconds / 0.9) * Math.exp(-(t - seconds) / 0.02));
      out[i] = Math.tanh(1.8 * env * (Math.sin(TAU * f * t) + 0.3 * Math.sin(2 * TAU * f * t)));
    }
    return fadeEnd(out);
  };
  const line = [33, 33, 36, 38];
  for (let bar = 0; bar < bars; bar++) {
    const t0 = bar * 4 * beat;
    for (const b of [0, 2, ...(bar % 2 ? [2.5] : [])]) place(mix, kick(), t0 + b * beat, 0.62);
    for (const b of [1, 3]) place(mix, snare(), t0 + b * beat, 0.4, -0.15);
    for (let e = 0; e < 8; e++) {
      const swing = e % 2 ? 0.04 : 0, open = e === 7 && bar % 2 === 1;
      place(mix, hat(open ? 0.22 : 0.035), t0 + (e / 2) * beat + swing, e % 2 ? 0.16 : 0.24, 0.45);
    }
    line.forEach((m, k) => place(mix, bass(m + (bar === 3 && k === 3 ? 2 : 0), beat * 0.9), t0 + k * beat, 0.3));
  }
  return mix;
}

/** Vowel formants (F1-F4 in Hz) of a soprano. */
const VOWELS: Record<string, number[]> = { a: [800, 1150, 2900, 3900], o: [450, 800, 2830, 3800], u: [325, 700, 2700, 3800], e: [400, 1600, 2700, 3300] };

/** A sung melody: harmonic glottal source with vibrato and glides through four formant resonators, one vowel per
 * note. Monophonic, so the pitch tools (YIN, sung notes) can follow it. */
export function voice(): Float32Array[] {
  const notes: [number, number, string][] = [[64, 0.6, 'a'], [67, 0.6, 'a'], [69, 1.2, 'o'], [67, 0.6, 'a'], [64, 0.6, 'e'], [62, 1.2, 'o'], [60, 0.6, 'a'], [62, 0.6, 'u'], [64, 1.8, 'a']];
  const start = 0.4, total = start + notes.reduce((s, n) => s + n[1], 0) + 1.4, n = Math.round(total * SR), rnd = random(11);
  const source = new Float32Array(n), pitch = new Float64Array(n), gain = new Float32Array(n), formant = Array.from({ length: 4 }, () => new Float32Array(n));
  // Pitch, loudness and vowel targets per sample: glides of 70 ms between notes, vibrato that sets in after 250 ms.
  let at = start;
  notes.forEach(([midi, seconds, vowel], k) => {
    const prev = k ? notes[k - 1]![0] : midi, a = Math.round(at * SR), b = Math.round((at + seconds) * SR);
    const prevVowel = VOWELS[k ? notes[k - 1]![2] : vowel]!, nextVowel = VOWELS[vowel]!;
    for (let i = a; i < b; i++) {
      const t = (i - a) / SR, glide = Math.min(1, t / 0.07), depth = 0.25 * Math.min(1, Math.max(0, (t - 0.25) / 0.3));
      pitch[i] = prev + (midi - prev) * (0.5 - 0.5 * Math.cos(Math.PI * glide)) + depth * Math.sin(TAU * 5.3 * t);
      const morph = Math.min(1, t / 0.12);
      for (let f = 0; f < 4; f++) formant[f]![i] = prevVowel[f]! + (nextVowel[f]! - prevVowel[f]!) * morph;
      gain[i] = 1;
    }
    at += seconds;
  });
  // Onset and release of the phrase, and the breath between the halves.
  const a0 = Math.round(start * SR), a1 = Math.round(at * SR);
  for (let i = 0; i < n; i++) {
    gain[i] = i < a0 ? 0 : i < a0 + 0.08 * SR ? (i - a0) / (0.08 * SR) : i < a1 ? 1 : Math.max(0, 1 - (i - a1) / (0.35 * SR));
    if (i >= a1) { pitch[i] = pitch[a1 - 1]!; for (let f = 0; f < 4; f++) formant[f]![i] = formant[f]![a1 - 1]!; }
    if (i < a0) { pitch[i] = notes[0]![0]; for (let f = 0; f < 4; f++) formant[f]![i] = VOWELS.a![f]!; }
  }
  // The glottal source: harmonics up to 8 kHz with a falling tilt, and a little breath noise.
  let phase = 0, drift = 0;
  for (let i = 0; i < n; i++) {
    drift = 0.999 * drift + 0.001 * (rnd() - 0.5) * 0.4;
    const f0 = midiHz(pitch[i]! + drift);
    phase = (phase + f0 / SR) % 1;
    let v = 0;
    for (let h = 1; h * f0 < 8000; h++) v += Math.sin(TAU * h * phase) / h ** 1.3;
    source[i] = gain[i]! * (v + 0.04 * (rnd() - 0.5));
  }
  // Four time-varying resonators in parallel (bandpass, constant 0 dB peak), coefficients every 32 samples.
  const out = new Float32Array(n), weights = [1, 0.6, 0.18, 0.08], q = [8, 10, 14, 16];
  for (let f = 0; f < 4; f++) {
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0, b0 = 0, a1 = 0, a2 = 0;
    for (let i = 0; i < n; i++) {
      if (i % 32 === 0) {
        const w = (TAU * formant[f]![i]!) / SR, al = Math.sin(w) / (2 * q[f]!), a0 = 1 + al;
        b0 = al / a0; a1 = (-2 * Math.cos(w)) / a0; a2 = (1 - al) / a0;
      }
      const y = b0 * source[i]! - b0 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = source[i]!; y2 = y1; y1 = y;
      out[i]! += weights[f]! * y;
    }
  }
  return [out, Float32Array.from(out)];
}

/** Short sounds with silence between, dry: plucked strings (Karplus-Strong) and a rim click, one about every second,
 * so a delay's repeats, a reverb's tail and a gate's closing are heard on their own. */
export function plucks(): Float32Array[] {
  const mix = stereo(6.4), rnd = random(23);
  const pluck = (midi: number, seconds: number) => {
    const period = SR / midiHz(midi), n = Math.floor(period), frac = period - n;
    const line = Float32Array.from({ length: n + 1 }, () => 2 * rnd() - 1);
    // a softer pick: smooth the initial burst once
    for (let i = 1; i < line.length; i++) line[i] = 0.5 * (line[i]! + line[i - 1]!);
    const out = new Float32Array(Math.round(seconds * SR));
    let at = 0;
    for (let i = 0; i < out.length; i++) {
      const a = line[at]!, b = line[(at + 1) % line.length]!;
      out[i] = a;
      // averaging with a fractional tap tunes the string; 0.985 sets a short decay: 0.985^330 is -43 dB per second at
      // 330 Hz, before the averaging filter's own loss
      line[at] = 0.985 * ((1 - frac) * 0.5 * (a + b) + frac * b);
      at = (at + 1) % line.length;
    }
    for (let i = 0; i < out.length; i++) out[i]! *= Math.min(1, (out.length - i) / (0.02 * SR));
    return out;
  };
  const click = () => {
    const out = biquad(Float32Array.from({ length: Math.round(0.08 * SR) }, () => 2 * rnd() - 1), 'bandpass', 1900, 2.5);
    for (let i = 0; i < out.length; i++) out[i] = 2.2 * out[i]! * Math.exp(-i / SR / 0.012) + 0.6 * Math.sin((TAU * 520 * i) / SR) * Math.exp(-i / SR / 0.02);
    return out;
  };
  place(mix, pluck(64, 0.9), 0.1, 0.6, -0.2);
  place(mix, pluck(71, 0.9), 1.1, 0.55, 0.2);
  place(mix, click(), 2.1, 0.5);
  place(mix, pluck(52, 1.2), 3.1, 0.65, -0.1);
  place(mix, pluck(67, 0.5), 4.1, 0.55, 0.15);
  place(mix, pluck(69, 0.9), 4.35, 0.55, 0.25);
  // peak at -3 dBFS: no limiter, so the transients stay as they are
  let peak = 0;
  for (const c of mix) for (const v of c) peak = Math.max(peak, Math.abs(v));
  const g = 10 ** (-3 / 20) / peak;
  return mix.map((c) => c.map((v) => v * g));
}

/** Adds `wet` of a plate reverb of `decay` seconds (and the chorus, when asked) to `dry`: defuss_reverb's Silver Arp
 * Plate program (its Classic Plate, Dattorro's network), wet only, without its Gain compensation, its high cut at 7 kHz. */
async function space(dry: Float32Array[], decay: number, wet: number, withChorus = false): Promise<Float32Array[]> {
  const base = withChorus ? await chorus({ sampleRate: SR, input: dry, params: { wet: 0.35, frequency: 0.3, voices: 2, modDepth: 0.4 } }) : dry;
  const mono = base[0]!.map((v, i) => 0.5 * (v + base[1]![i]!));
  const [l, r] = await reverb({ sampleRate: SR, input: [mono, mono], params: { preset: 3, decay, preDelay: 20, highCut: 7000, wet: 1, gainMatch: 0 } });
  return base.map((c, k) => c.map((v, i) => v + wet * (k ? r! : l!)[i]!));
}

/** Integrated loudness (LUFS) and maximum true peak (dBTP) of a stereo recording, read at its last frame. */
export async function measure(mix: Float32Array[]): Promise<{ lufs: number; truePeak: number }> {
  const out = await loudness({ sampleRate: SR, input: mix });
  const last = mix[0]!.length - 1;
  return { lufs: out[2]![last]!, truePeak: out[4]![last]! };
}

/** Gain to `target` LUFS, then the limiter at -1 dBTP; the second pass corrects the loudness the limiter took. */
async function master(mix: Float32Array[], target = -16): Promise<Float32Array[]> {
  const lookahead = 0.005, latency = Math.round(lookahead * SR);
  let out = mix;
  for (let pass = 0; pass < 2; pass++) {
    const { lufs } = await measure(out);
    const g = 10 ** ((target - lufs) / 20);
    const limited = await limiter({ sampleRate: SR, input: out.map((c) => c.map((v) => v * g)), params: { ceiling: -1.2, release: 0.15 }, capacity: lookahead, tail: lookahead });
    out = limited.map((c) => c.slice(latency, latency + mix[0]!.length));
  }
  return out;
}

/** 16-bit PCM WAV with TPDF dither from a seeded generator. */
export function wav16(channels: Float32Array[], seed: number): Uint8Array {
  const frames = channels[0]!.length, data = frames * channels.length * 2, rnd = random(seed);
  const out = new DataView(new ArrayBuffer(44 + data));
  const put = (at: number, s: string) => [...s].forEach((ch, i) => out.setUint8(at + i, ch.charCodeAt(0)));
  put(0, 'RIFF'); out.setUint32(4, 36 + data, true); put(8, 'WAVE');
  put(12, 'fmt '); out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, channels.length, true);
  out.setUint32(24, SR, true); out.setUint32(28, SR * channels.length * 2, true); out.setUint16(32, channels.length * 2, true); out.setUint16(34, 16, true);
  put(36, 'data'); out.setUint32(40, data, true);
  for (let i = 0; i < frames; i++)
    channels.forEach((c, k) => {
      const v = Math.round(c[i]! * 32767 + rnd() - rnd());
      out.setInt16(44 + 2 * (i * channels.length + k), Math.max(-32768, Math.min(32767, v)), true);
    });
  return new Uint8Array(out.buffer);
}

/** The dry voice in the center, 3 LU above the keys in stereo, mastered like the others. The voice is the same in
 * both channels, so it sits in the mid alone: soloing the side plays the keys' width without the voice, which makes
 * the stereo imager's mid and side outputs plainly different (with keys alone they carried the same notes, 1.4 dB
 * apart on the card: plans/2026-12-06_17-57_sound-controls-speed.md, section 4). */
async function song(wideKeys: Float32Array[], dryVoice: Float32Array[]): Promise<Float32Array[]> {
  const n = Math.max(wideKeys[0]!.length, dryVoice[0]!.length), out = [new Float32Array(n), new Float32Array(n)];
  const [k, v] = await Promise.all([measure(wideKeys), measure(dryVoice)]);
  const g = 10 ** ((k.lufs - v.lufs + 3) / 20);
  out.forEach((c, ch) => {
    c.set(wideKeys[ch]!);
    for (let i = 0; i < dryVoice[0]!.length; i++) c[i]! += g * dryVoice[0]![i]!;
  });
  return master(out);
}

export async function recordings(): Promise<Record<'keys' | 'groove' | 'voice' | 'plucks' | 'song', Float32Array[]>> {
  const wideKeys = await space(keys(), 2.4, 0.22, true);
  return {
    keys: await master(wideKeys),
    groove: await master(await space(groove(), 0.8, 0.08)),
    voice: await master(await space(voice(), 2.2, 0.3)),
    plucks: plucks(),
    song: await song(wideKeys, voice()),
  };
}

if (import.meta.main) {
  const dir = process.argv[2] ?? join(import.meta.dir, '../docs/audio');
  mkdirSync(dir, { recursive: true });
  for (const [name, channels] of Object.entries(await recordings())) {
    writeFileSync(join(dir, `${name}.wav`), wav16(channels, name.length));
    const { lufs, truePeak } = await measure(channels);
    console.log(`${new Date().toISOString()} INFO wrote name=${name} seconds=${(channels[0]!.length / SR).toFixed(2)} lufs=${lufs.toFixed(2)} truePeak=${truePeak.toFixed(2)}`);
  }
}
