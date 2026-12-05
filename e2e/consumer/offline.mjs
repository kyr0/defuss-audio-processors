// Renders input/e2e.wav through every processor with the installed package, as a Node user would, tracks the pitch
// of its sweep with yin, round-trips a block through the FFT and transcribes the taps of input/tap-example.wav with
// the profile defuss-drum-machine saved for it, and collects the notes of a synthesized sung phrase. VERIFIED: make e2e
// runs it, ranks the chord of the CC BY guitar take input/c-major.wav, and fails on silent or non-finite output, a yin
// track outside the sweep's range, an FFT round trip off by more than 1e-6, taps off the example's schedule, sung notes
// other than the phrase's, chord lists other than the chord-ranking lab's for the take, or Basic Pitch missing a sine's
// note.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { create as createFFT } from 'defuss-audio-processors/analysis/fft';
import { sliceActivation } from 'defuss-audio-processors/analysis/basic_pitch';
import { rankAudio, rankNotes } from 'defuss-audio-processors/analysis/chords';
import { combine, sungNotes } from 'defuss-audio-processors/analysis/sung_notes';
import { detectTaps, kickEvents, quantizeKicks, refineCountIn } from 'defuss-audio-processors/analysis/tapping';
import { resample } from 'defuss-audio-processors/utilities/resampler';
import { processors, sungPhrase } from './modules.mjs';
import { decodeWav, encodeWav } from './wav.mjs';

const [wavPath, outDir] = process.argv.slice(2);
const { sampleRate, channels } = decodeWav(readFileSync(wavPath));
const mono = [Float32Array.from(channels[0], (v, i) => 0.5 * (v + channels[1][i]))];
// Chosen settings per module; any other module renders the stereo file (a mono-input one the downmix, a generator
// one second) with default parameters and a 0.5 s tail.
const chosen = {
  onepole_filter: { params: { mode: 1, cutoff: 200 } },
  trapezoidal_svf: { params: { mode: 0, cutoff: 800, q: 4 }, events: [{ frame: sampleRate / 2, param: 'cutoff', value: 4000 }] },
  adaa_saturate: { params: { shape: 0, drive: 18 } },
  delay_line: { params: { time: 0.125 }, tail: 0.25 },
  plate: { input: mono, params: { decay: 1.5 }, tail: 2 },
  yin: { input: [channels[1]], params: { hop: 0.005, fmax: 20000 } }, // the right channel holds the sweep alone
  legato_filter: { events: [{ frame: 1000, param: 'trigger', value: 2 }] }, // passes this note-on; silent otherwise
  distortion: { params: { type: 2, drive: 12 } },
  delay: { params: { frequency: 4, feedback: 0.4, wet: 0.4, style: 2 }, tail: 1 }, // ping-pong echoes every 0.25 s
  reverb: { params: { wet: 0.4 }, tail: 3 },
  equalizer: { params: { lowGain: 6, bandGain: -9, highMode: 1, highCutoff: 120 } },
  // The input six times at stepped gains: loudness range needs level changes over more than 3 s.
  loudness_meter: { input: channels.map((c) => { const out = new Float32Array(6 * c.length); [1, 0.5, 0.25, 1, 0.5, 0.25].forEach((g, k) => out.set(c.map((v) => g * v), k * c.length)); return out; }) },
  // Reference, then the same signal 6 dB down: the output is the signal brought back to the reference's loudness.
  loudness_match: { input: [channels[0], channels[1], channels[0].map((v) => 0.5 * v), channels[1].map((v) => 0.5 * v)], params: { window: 0.4 } },
  limiter: { params: { ceiling: -12 } }, // the input peaks near -4 dBTP, so -12 limits
  // Generators that stay silent without a trigger: a gate held for 0.5 s, two note-ons.
  envelope: { params: { gate: 1, sustain: 0.5 }, events: [{ frame: sampleRate / 2, param: 'gate', value: 0 }] },
  trigger_random: { params: { noteOn: 1 }, events: [{ frame: 9600, param: 'noteOn', value: 1 }] },
  sample_source: { sample: { sampleRate, channels }, params: { transpose: 7 } }, // plays the input recording a fifth up
};
// The package does not export its package.json, so read it next to the resolved entry point (dist/index.js).
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.resolve('defuss-audio-processors')), 'utf8'));
const inputFor = (spec) => (spec.inputs === 0 ? [] : spec.inputs === 1 ? mono : channels);
const jobs = (await processors(pkg, (s) => import(s))).map((p) => [p, {
  input: inputFor(p.spec), frames: p.spec.inputs === 0 ? sampleRate : undefined, tail: 0.5, ...chosen[p.spec.name],
}]);
const report = {};
const outputs = {};
for (const [processor, options] of jobs) {
  const started = performance.now();
  const output = await processor.render({ sampleRate, ...options });
  const ms = performance.now() - started;
  outputs[processor.spec.name] = output;
  writeFileSync(join(outDir, `${processor.spec.name}.wav`), encodeWav(sampleRate, output));
  const rms = output.map((c) => Math.sqrt(c.reduce((e, v) => e + v * v, 0) / c.length));
  if (!rms.every((v) => v > 1e-4 && Number.isFinite(v))) throw new Error(`${processor.spec.name}: silent or non-finite output`);
  report[processor.spec.name] = { channels: output.length, frames: output[0].length, rms, ms: Math.round(ms) };
}
// yin: every confident estimate must lie on the sweep, 50 Hz * 240^(t / 0.6), between its frequencies at the start and
// the end of the analysis window.
const [hz, confidence] = outputs.yin;
const sweep = (t) => 50 * 240 ** (Math.min(Math.max(t, 0), 0.6) / 0.6);
const window = 2048 / sampleRate;
let confident = 0;
for (let i = 239; i < hz.length; i += 240) {
  if (confidence[i] < 0.9) continue;
  confident++;
  const t = (i + 1) / sampleRate;
  if (!(hz[i] >= 0.95 * sweep(t - window) && hz[i] <= 1.05 * sweep(t)))
    throw new Error(`yin: ${hz[i]} Hz at ${t.toFixed(3)} s is off the sweep`);
}
if (confident < 10) throw new Error(`yin: only ${confident} confident estimates on the sweep`);
report.yin.confidentEstimates = confident;

const fft = await createFFT(1024);
fft.time.set(mono[0].subarray(0, 1024));
const spectrum = fft.forward().slice();
const back = fft.inverse();
const roundTrip = Math.max(...back.map((v, i) => Math.abs(v / 1024 - mono[0][i])));
if (!(roundTrip < 1e-6) || !spectrum.every(Number.isFinite)) throw new Error(`fft: round trip off by ${roundTrip}`);
report.fft = { size: fft.size, roundTrip };

// The resampler is a tool, not a processor: a round trip through 44.1 kHz must give back a band-limited input (997 Hz
// and 15 kHz, inside the 19.8 kHz passband there; the e2e input's sweep reaches 20 kHz and would be cut, rightly).
const tones = [0, 1].map((k) => Float32Array.from({ length: sampleRate }, (_, i) => 0.4 * Math.sin(2 * Math.PI * 997 * i / sampleRate + k) + 0.2 * Math.sin(2 * Math.PI * 15000 * i / sampleRate)));
const there = await resample({ sampleRate, channels: tones }, 44100);
const back44 = await resample(there, sampleRate);
if (back44.channels[0].length !== tones[0].length) throw new Error(`resampler: ${back44.channels[0].length} frames back, ${tones[0].length} in`);
const middle = (x) => x.subarray(4800, x.length - 4800);
let err = 0, ref = 0;
tones.forEach((c, k) => middle(c).forEach((v, i) => { const d = middle(back44.channels[k])[i] - v; err += d * d; ref += v * v; }));
const roundTripDb = 10 * Math.log10(err / ref);
if (!(roundTripDb < -100)) throw new Error(`resampler: round trip error ${roundTripDb.toFixed(1)} dB`);
report.resampler = { frames: there.channels[0].length, roundTripDb: +roundTripDb.toFixed(1) };

// Tap detection is a tool: the example take holds a four-tap count-in and six kicks, with contacts at 0.6 s plus these
// times (defuss-drum-machine's scripts/build-tap-example.mjs), detected with the profile the original saved.
const example = decodeWav(readFileSync(join(dirname(wavPath), 'tap-example.wav')));
const profile = JSON.parse(readFileSync(join(dirname(wavPath), 'tap-example-profile.json'), 'utf8'));
const taps = await detectTaps(example.channels[0], profile);
const schedule = [0, 0.5, 1, 1.5, 2, 2.375, 2.75, 3, 3.375, 3.75].map((t) => 0.6 + t);
if (taps.length !== schedule.length) throw new Error(`tapping: ${taps.length} taps, expected ${schedule.length}`);
const maxErrorMs = Math.max(...taps.map((t, i) => 1000 * Math.abs(t.time - schedule[i])));
if (!(maxErrorMs < 2)) throw new Error(`tapping: a tap ${maxErrorMs.toFixed(1)} ms off its contact`);
const clock = refineCountIn(taps.slice(0, 4).map((t) => t.time), taps.slice(4));
const kicks = quantizeKicks(taps.slice(4), clock);
const steps = kicks.map((k) => k.step);
if (steps.join() !== '0,3,6,8,11,14' || Math.abs(clock.bpm - 120) > 0.5) throw new Error(`tapping: steps ${steps} at ${clock.bpm} BPM`);
report.tapping = { taps: taps.length, frames: taps.map((t) => t.frame), maxErrorMs: +maxErrorMs.toFixed(2), bpm: +clock.bpm.toFixed(3), steps, events: kickEvents(kicks, 48000, clock.downbeat).length };

// The sung-note accumulator is a tool: a C-E-G phrase gives those three notes, and combined with a sung C3 the
// lowest note is the C3.
const upper = await sungNotes(sungPhrase([60, 64, 67], 48000), { sampleRate: 48000 });
const bass = await sungNotes(sungPhrase([48], 48000), { sampleRate: 48000 });
const both = combine([upper, bass]);
const sung = { notes: upper.notes.map((n) => n.midi), lowest: upper.lowest, combined: both.notes.map((n) => n.midi), combinedLowest: both.lowest };
if (sung.notes.join() !== '60,64,67' || sung.lowest !== 60 || both.lowest !== 48 || sung.combined.length !== 4)
  throw new Error(`sung notes: ${JSON.stringify(sung)}`);
report.sung = sung;

// Chord ranking is a tool: the lab's rankings of its C-major guitar take (severyn-k, Isolated Guitar Chords Dataset,
// CC BY 4.0) with Basic Pitch (the default engine) and with the spectral fusion, and the sung phrase's notes ranked by
// name over their lowest note. Basic Pitch alone: a 0.55 s sine at 440 Hz peaks on MIDI 69.
const take = decodeWav(readFileSync(join(dirname(wavPath), 'c-major.wav')));
const ranked = await rankAudio(take), fused = await rankAudio(take, { engine: 'fusion' });
const named = rankNotes(upper.notes.map((n) => n.midi), { bass: upper.lowest });
const chords = { whole: ranked.choices.map((c) => c.chord), fusion: fused.choices.map((c) => c.chord), bassHint: ranked.bass_hint, notes: named.choices.map((c) => c.chord) };
if (chords.whole.join() !== 'C:maj,C:maj7,C:maj6,C:add9,C:7' || chords.fusion.join() !== 'C:maj,C:maj7,C:5,C:add9,C:7' || chords.bassHint !== 'C' || chords.notes[0] !== 'C:maj')
  throw new Error(`chords: ${JSON.stringify(chords)}`);
const sine = await sliceActivation(Float32Array.from({ length: 12128 }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 440 * i) / 22050)));
chords.sine = Array.from(sine);
const peak = chords.sine.indexOf(Math.max(...chords.sine)) + 21;
if (peak !== 69) throw new Error(`basic pitch: a 440 Hz sine peaks on MIDI ${peak}`);
report.chords = chords;

writeFileSync(join(outDir, 'e2e-offline.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report));
