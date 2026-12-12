// Renders input/e2e.wav through every processor with the installed package, as a Node user would, tracks the pitch
// of its sweep with yin, round-trips a block through the FFT and transcribes the taps of input/tap-example.wav with
// the profile defuss-drum-machine saved for it, and collects the notes of a synthesized sung phrase. VERIFIED: make e2e
// runs it, ranks the chord of the CC BY guitar take input/c-major.wav, and fails on silent or non-finite output, a yin
// track outside the sweep's range, an FFT round trip off by more than 1e-6, taps off the example's schedule, sung notes
// other than the phrase's, chord lists other than the chord-ranking lab's for the take, Basic Pitch missing a sine's
// note, a key other than C major for the take, a tempo off a synthesized 128 BPM click track, and the EDM effects'
// stated properties (tape stop, stutter, sidechain, clipper ceiling, pitch shift).
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { create as createFFT } from 'defuss-audio-processors/analysis/fft';
import { sliceActivation } from 'defuss-audio-processors/analysis/basic_pitch';
import { rankAudio, rankNotes } from 'defuss-audio-processors/analysis/chords';
import { detectKey, KeyDetector } from 'defuss-audio-processors/analysis/key_detect';
import { combine, sungNotes } from 'defuss-audio-processors/analysis/sung_notes';
import { detectTaps, kickEvents, quantizeKicks, refineCountIn } from 'defuss-audio-processors/analysis/tapping';
import { detectTempo, TempoDetector } from 'defuss-audio-processors/analysis/tempo_detect';
import { resample } from 'defuss-audio-processors/utilities/resampler';
import { bakeCurve, checkCurve, curveSignal, evaluateCurve, MusicalClock, TempoMap } from 'defuss-audio-processors';
import { interpolator } from 'defuss-audio-processors/modulators/interpolator';
import { cachedAnalysis, decayTime, dynamicEqRack, harmonics, learnFloor, floorParams, pitchControl, mixSlots, stereoLevels, prepareSample, tapTempo, gatedReverb, gridFrame, learnThreshold, measureResponse, rackOf, SIBILANCE, readRackFile, renderRack, stamps, volumeShaperRack, widthShaperRack, writeRackFile } from 'defuss-audio-processors';
import { parametricEq } from 'defuss-audio-processors/effects/parametric_eq';
import { dynamicEq } from 'defuss-audio-processors/effects/dynamic_eq';
import { defussReverb } from 'defuss-audio-processors/effects/defuss_reverb';
import { adaaSaturate } from 'defuss-audio-processors/effects/adaa_saturate';
import { NOISE_PRESETS, noise as noiseProducer } from 'defuss-audio-processors/producers/noise';
import { reverb } from 'defuss-audio-processors/effects/reverb';
import { sidechainGate } from 'defuss-audio-processors/effects/sidechain_gate';
import { linkwitzRileyFilter } from 'defuss-audio-processors/filters/linkwitz_riley_filter';
import { envelopeFollower } from 'defuss-audio-processors/modulators/envelope_follower';
import { ladderFilter } from 'defuss-audio-processors/filters/ladder_filter';
import { pitchShifter } from 'defuss-audio-processors/effects/pitch_shifter';
import { patchToRack } from 'defuss-audio-processors/ui/patch/to-rack';
import { audioCable, INPUT, INPUT_PORTS, modulePorts, OUTPUT, OUTPUT_PORTS, patchNode } from 'defuss-audio-processors/ui/patch/model';
import { clickTrack, instrumentsOf, processors, sungPhrase, wasmModules } from './modules.mjs';
import { lm1Collection } from 'defuss-audio-processors/producers/lm1';
import { decodeWav, encodeWav } from './wav.mjs';

const [wavPath, outDir] = process.argv.slice(2);
const { sampleRate, channels } = decodeWav(readFileSync(wavPath));
const mono = [Float32Array.from(channels[0], (v, i) => 0.5 * (v + channels[1][i]))];
// Chosen settings per module; any other module renders the stereo file (a mono-input one the downmix, a generator
// one second) with default parameters and a 0.5 s tail.
const chosen = {
  onepole_filter: { params: { mode: 1, cutoff: 200 } },
  trapezoidal_svf: { params: { mode: 0, cutoff: 800, q: 4 }, events: [{ frame: sampleRate / 2, param: 'cutoff', value: 4000 }] },
  adaa_saturate: { params: { shape: 0, drive: 18, output: -12, mix: 0.5 } },
  delay_line: { params: { time: 0.125 }, tail: 0.25 },
  defuss_reverb: { params: { mode: 0, decay: 1.5, wet: 0.4 }, tail: 2 }, // its Classic Plate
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
  limiter: { params: { ceiling: -12, gain: 6 } }, // the input peaks near -4 dBTP, so -12 limits, harder with +6 dB in
  // Generators that stay silent without a trigger: a gate held for 0.5 s, two note-ons.
  envelope: { params: { gate: 1, sustain: 0.5 }, events: [{ frame: sampleRate / 2, param: 'gate', value: 0 }] },
  trigger_random: { params: { noteOn: 1 }, events: [{ frame: 9600, param: 'noteOn', value: 1 }] },
  interpolator: { params: { value: 33, time: 0.25 }, events: [{ frame: sampleRate / 2, param: 'value', value: 80 }] },
  // the drum machines (defuss-drum-machine, installed beside this package): a kick and a snare
  dm909: { events: [{ frame: 2400, param: 'kick', value: 120 }, { frame: 24000, param: 'snare', value: 100 }] },
  dm808: { events: [{ frame: 2400, param: 'bd', value: 120 }, { frame: 24000, param: 'sd', value: 100 }] },
  // the LM-1 (defuss-music-workstation, installed beside this package) on the docs' ten-sound collection: C4 and E4
  lm1: { sample: lm1Collection(Uint8Array.from(readFileSync('lm1.dmw')).buffer, sampleRate), events: [{ frame: 2400, param: 'key', value: 60 }, { frame: 2400, param: 'noteOn', value: 100 }, { frame: 24000, param: 'key', value: 64 }, { frame: 24000, param: 'noteOn', value: 100 }] },
  arp: { params: { from: 3, to: 4 } },
  // slot 1 the input, slot 2 the input with its right channel inverted, summed to mono: the downmix keeps the low end
  mixer: { input: [channels[0], channels[1], channels[0], channels[1].map((v) => -v), ...Array.from({ length: 12 }, () => new Float32Array(channels[0].length))], params: { mode: 1, in2: 2 } },
  parameter_producer: { params: { modulationType: 1, from: 3, to: 4 } },
  sample_source: { sample: { sampleRate, channels }, params: { transpose: 7 } }, // plays the input recording a fifth up
  // Four inputs, the audio (the vocoder's carrier) pair and then the key (modulator) pair: here the input is both, so
  // the key compresses the audio; the input peaks near -4 dB, so -30 dB compresses.
  sidechain_compressor: { input: [channels[0], channels[1], channels[0], channels[1]], params: { threshold: -30, ratio: 10, lookahead: 0.005 }, tail: 0.005 },
  // the key carves the audio's low band: -12 dB at 150 Hz above -30 dB of key
  sidechain_eq: { input: [channels[0], channels[1], channels[0], channels[1]], params: { frequency: 150, range: -12, threshold: -30, ratio: 10 } },
  vocoder: { input: [channels[0], channels[1], channels[0], channels[1]] },
  // Defaults that pass the input unchanged, or nearly: settings that make each module act.
  transient_shaper: { params: { attack: 0.5, sustain: -0.5, mix: 0.7 } },
  gate: { params: { keyHighpass: 300 } },
  multiband_compressor: { params: { lowCrossover: 200, highCrossover: 4000 } },
  parametric_eq: { params: { b1Type: 4, b1Frequency: 120, b4Type: 1, b4Gain: 9, b4Q: 2, b4Channel: 1, b8Type: 5, b8Frequency: 8000 } }, // band 4 on the mid only
  clipper: { params: { drive: 12, ceiling: -6 } }, // safety on by default: no sample above the ceiling
  stereo_imager: { params: { width: 1.5, monoBelow: 120, lowWidth: 0.5, highWidth: 1.6 } }, // three bands
  frequency_shifter: { params: { shift: 100, feedback: 0.5 } },
  // Stop at 0.1 s over 0.3 s, start at 0.6 s over 0.15 s, then the 20 ms crossfade onto the input.
  tape_stop: { params: { stopTime: 0.3, startTime: 0.15 }, events: [{ frame: 4800, param: 'stop', value: 1 }, { frame: 28800, param: 'stop', value: 0 }] },
  // On at 0.1 s; 1/16 at 120 bpm is 6,000 samples; off after four repeats.
  stutter: { params: { bpm: 120, division: 3 }, events: [{ frame: 4800, param: 'active', value: 1 }, { frame: 28900, param: 'active', value: 0 }] },
  pitch_shifter: { params: { semitones: 7, formant: 1 }, tail: 0.05 }, // a fifth up, formants kept; latency 2,047 frames
};
// The package does not export its package.json, so read it next to the resolved entry point (dist/index.js).
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.resolve('defuss-audio-processors')), 'utf8'));
// a keyed module (four inputs: audio, then key) hears the file as both
const inputFor = (spec) => (spec.inputs === 0 ? [] : spec.inputs === 1 ? mono : spec.inputs === 4 ? [...channels, ...channels] : channels);
const everything = await processors(pkg, (s) => import(s));
const jobs = wasmModules(everything).map((p) => [p, {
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
// The interpolator starts at its first value and has glided to the next a quarter second after the change.
const glide = outputs.interpolator[0];
if (glide[0] !== 33 || glide[sampleRate - 1] !== 80 || !(glide[sampleRate / 2 + 100] > 33 && glide[sampleRate / 2 + 100] < 80))
  throw new Error(`interpolator: ${glide[0]} -> ${glide[sampleRate / 2 + 100]} -> ${glide[sampleRate - 1]}, not 33, a glide, 80`);
// arp plays 3 and 4 on the 1/16 grid at 128 bpm; the envelope's triangle, quantized to 3..4, plays only 3 and 4; fed
// to the interpolator's input (source input), the producer's steps glide with no step (requested 2026-12-07)
const T = Math.round((sampleRate * 60) / 128 / 4), arpOut = outputs.arp[0], pp = outputs.parameter_producer[0];
if (arpOut[0] !== 3 || arpOut[T] !== 4 || arpOut.some((v) => v !== 3 && v !== 4)) throw new Error('arp: not 3, 4 on the grid');
if (!pp.includes(4) || pp.some((v) => v !== 3 && v !== 4)) throw new Error('parameter_producer: values outside 3..4');
const [mixL, mixR] = outputs.mixer;
if (!mixL.every((v, i) => v === mixR[i])) throw new Error('mixer: mono mode is not the same on both channels');
const interpolatorModule = jobs.find(([p]) => p.spec.name === 'interpolator')[0];
const [chained] = await interpolatorModule.render({ sampleRate, input: [pp], params: { source: 1, time: 0.05 } });
const largest = chained.reduce((m, v, i) => (i ? Math.max(m, Math.abs(v - chained[i - 1])) : 0), 0);
if (!(largest < 1 / (0.05 * sampleRate) + 1e-6) || !chained.some((v) => v > 3.4 && v < 3.6))
  throw new Error(`parameter_producer -> interpolator: largest step ${largest}, not a glide`);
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

// The EDM effects' properties, as their headers state them (c/effects/<module>.h) and their tests check them.
const [input0] = channels, n0 = input0.length;
const tape = outputs.tape_stop[0];
const tapeCopy = (a, b) => { for (let i = a; i < b; i++) if (!Object.is(tape[i], input0[i])) return i; return -1; };
// Play copies the input; the stop ends in silence at 4,800 + 0.3 s; from M + X samples after the start (the 0.15 s
// spin-up plus the 20 ms crossfade) the output is the input again, bit for bit.
if (tapeCopy(0, 4800) >= 0 || tapeCopy(28800 + 7200 + 960, n0) >= 0 || !tape.subarray(4800 + 14400, 28800).every((v) => v === 0))
  throw new Error(`tape_stop: first difference in play ${tapeCopy(0, 4800)}, after the restart ${tapeCopy(36960, n0)}`);
// The slice from 0.1 s repeats every 6,000 samples, bit for bit between its 96-sample fades; after the off fade the
// output is the input.
const stut = outputs.stutter[0];
for (let k = 96; k < 5904; k++) if (!Object.is(stut[4800 + 6000 + k], input0[4800 + k])) throw new Error(`stutter: repeat differs at ${k}`);
for (let i = 28900 + 96; i < n0; i++) if (!Object.is(stut[i], input0[i])) throw new Error(`stutter: not the input at ${i} after the off fade`);
// The input as its own key, compressed at -30 dB and ratio 10: the measured drop is about 20 dB.
const rmsOf = (x) => Math.sqrt(x.reduce((e, v) => e + v * v, 0) / x.length);
const duck = [0, 1].map((c) => 20 * Math.log10(rmsOf(outputs.sidechain_compressor[c].subarray(0, n0)) / rmsOf(channels[c])));
if (!duck.every((d) => d < -10)) throw new Error(`sidechain_compressor: output only ${duck.map((d) => d.toFixed(1))} dB below the input`);
// With safety on (the default), no sample above the -6 dB ceiling (float rounding of the ceiling allowed).
const clipPeak = Math.max(...outputs.clipper.map((c) => c.reduce((m, v) => Math.max(m, Math.abs(v)), 0)));
if (!(clipPeak <= 10 ** (-6 / 20) * (1 + 1e-6))) throw new Error(`clipper: peak ${clipPeak} above the -6 dB ceiling`);
// The follower's output is a control in [0, 1].
if (!outputs.envelope_follower[0].every((v) => v >= 0 && v <= 1)) throw new Error('envelope_follower: output outside [0, 1]');
// A 440 Hz sine a fifth up peaks within one bin of 659.26 Hz (16,384-point FFT from 0.25 s, past the latency).
const byName = Object.fromEntries(jobs.map(([p]) => [p.spec.name, p]));
const a440 = Float32Array.from({ length: sampleRate }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 440 * i) / sampleRate));
const [shifted] = await byName.pitch_shifter.render({ sampleRate, input: [a440], params: { semitones: 7 }, tail: 0.05 });
const wide = await createFFT(16384);
wide.time.set(shifted.subarray(sampleRate / 4, sampleRate / 4 + 16384));
const bins = wide.forward();
let loudest = 1;
for (let k = 2; k < 8192; k++) if (bins[2 * k] ** 2 + bins[2 * k + 1] ** 2 > bins[2 * loudest] ** 2 + bins[2 * loudest + 1] ** 2) loudest = k;
const fifth = (loudest * sampleRate) / 16384;
if (!(Math.abs(fifth - 440 * 2 ** (7 / 12)) <= sampleRate / 16384)) throw new Error(`pitch_shifter: a fifth above 440 Hz peaks at ${fifth} Hz`);
report.edm = { tapeStop: 'play and restart bit for bit, stop silent', stutter: 'repeats and the input after the off fade bit for bit', sidechainDb: duck.map((d) => +d.toFixed(1)), clipperPeak: +clipPeak.toFixed(6), pitchFifthHz: +fifth.toFixed(2) };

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

// Key detection is a tool: the guitar take is a C major chord, which reads C major (8B), whole and in 128-frame blocks.
const key = await detectKey(take), keyStream = await KeyDetector.open({ sampleRate: take.sampleRate });
for (let i = 0; i < take.channels[0].length; i += 128) keyStream.push(take.channels[0].subarray(i, i + 128));
const keyStreamed = keyStream.finish();
if (key.keys[0]?.key !== 'C major' || key.keys[0].camelot !== '8B' || keyStreamed.keys[0]?.key !== 'C major')
  throw new Error(`key: ${JSON.stringify(key.keys.slice(0, 3))}, streamed ${JSON.stringify(keyStreamed.keys.slice(0, 1))}`);
report.key = { best: key.keys[0], streamed: keyStreamed.keys[0].key, chroma: key.chroma };

// Tempo detection is a tool: the e2e inputs hold no steady beat, so a synthesized click track at 128 BPM from 0.25 s
// reads 128 BPM within 0.1 and its first beat within 15 ms, whole and in 128-frame blocks.
const clicks = clickTrack(128, 0.25, 10, 48000);
const tempo = await detectTempo({ sampleRate: 48000, channels: [clicks] }), tempoStream = await TempoDetector.open({ sampleRate: 48000 });
for (let i = 0; i < clicks.length; i += 128) tempoStream.push(clicks.subarray(i, i + 128));
const tempoStreamed = tempoStream.finish();
if (Math.abs(tempo.bpm - 128) > 0.1 || Math.abs(tempo.beatOffset - 0.25) > 0.015 || tempoStreamed.bpm !== tempo.bpm)
  throw new Error(`tempo: ${JSON.stringify(tempo)}, streamed ${tempoStreamed.bpm}`);
report.tempo = { bpm: tempo.bpm, beatOffset: tempo.beatOffset, confidence: tempo.confidence, streamed: tempoStreamed.bpm };

// A drawn curve read back from its saved text, baked and played on the musical clock at 120 BPM across a seek, then
// rendered as a modulation signal (plans/01-existing-processors-20261210-bfd26955.md A2): every frame within the bake's
// 1e-4 of the curve at its beat, and the render's output the signal at the end of each 64-frame step.
const saved = JSON.stringify({ format: 'defuss-curve', version: 1, domain: 'unipolar', rate: { beats: 1 }, points: [
  { id: 'a', x: 0, y: 0, segment: 'power', power: 4, smooth: true }, { id: 'b', x: 0.7, y: 1, segment: 'line' }, { id: 'c', x: 0.9, y: 0.2, segment: 'line' }] });
const curve = checkCurve(JSON.parse(saved)), baked = bakeCurve(curve, 1e-4);
const clockRun = new MusicalClock(48000, new TempoMap([{ beat: 0, bpm: 120 }]));
clockRun.schedule({ frame: 0, kind: 'play' });
clockRun.schedule({ frame: 30000, kind: 'seek', beat: 3.25 });
const curveOut = new Float32Array(96000);
let curveError = 0;
for (let at = 0; at < curveOut.length; at += 128) {
  const spans = clockRun.advance(128);
  curveSignal(baked, spans, curveOut.subarray(at), at);
  for (const s of spans) for (let f = s.frame; f < s.frame + s.frames; f++) curveError = Math.max(curveError, Math.abs(curveOut[f] - evaluateCurve(curve, clockRun.beatAt(s, f))));
}
const [moved] = await interpolator.render({ sampleRate: 48000, input: [new Float32Array(96000)], params: { value: 0, time: 0 },
  modulation: { value: { signal: curveOut, range: { min: 0, max: 1, scale: { kind: 'linear' } } } } });
const stepped = moved.every((v, n) => v === curveOut[Math.min(curveOut.length, (Math.floor(n / 64) + 1) * 64) - 1]);
if (!(curveError <= 1e-4 + 1e-7) || !stepped) throw new Error(`curve on the clock: error ${curveError}, render follows the signal: ${stepped}`);
report.curve = { maxError: curveError, atSeek: curveOut[30000], renderFollowsSignal: stepped };

// A rack (plans/01-existing-processors-20261210-bfd26955.md A3, scene 2): the e2e file through a dry branch and an
// inverted pitch_shifter branch at 0 st; the rack delays the dry branch by the shifter's 2047 frames, so they cancel.
const rackOut = await renderRack({
  nodes: [{ id: 'pitch', kind: 'processor', processor: 'effects/pitch_shifter' }, { id: 'invert', kind: 'gain', gain: -1 }],
  audio: [{ from: 'input', to: 'output' }, { from: 'input', to: 'pitch' }, { from: 'pitch', to: 'invert' }, { from: 'invert', to: 'output' }],
}, { sampleRate, processors: { 'effects/pitch_shifter': pitchShifter }, input: channels, tail: 0.1 });
const rackPeak = Math.max(...rackOut.map((c) => c.reduce((m, v) => Math.max(m, Math.abs(v)), 0)));
const inputPeak = Math.max(...channels.map((c) => c.reduce((m, v) => Math.max(m, Math.abs(v)), 0)));
if (!(rackPeak < 1e-4 * inputPeak) || rackOut[0].length !== channels[0].length + Math.round(0.1 * sampleRate))
  throw new Error(`rack: the compensated null left a peak of ${rackPeak} (input peak ${inputPeak})`);
report.rack = { nullPeak: rackPeak, inputPeak };

// A saved v1 patch bounced as a rack (plans/01 A3, "read v1"): the input into the pitch shifter switched off, so the
// patch plays its input, delayed by nothing once the rack trims the latency it compensates.
const patchDoc = {
  schemaVersion: 1, id: 'bounce', title: 'bounce', groups: [],
  nodes: [patchNode('in', INPUT, 'Input', 0, 0, INPUT_PORTS), patchNode('out', OUTPUT, 'Output', 0, 0, OUTPUT_PORTS, { muted: false }),
    patchNode('pitch', 'effects/pitch_shifter', 'Pitch', 0, 0, modulePorts('effect'), { params: { semitones: 5 }, power: false })],
  edges: [audioCable('e1', 'in', 'pitch'), audioCable('e2', 'pitch', 'out')],
};
const bounceModules = new Map([['effects/pitch_shifter', { path: 'effects/pitch_shifter', label: 'Pitch', group: 'effects', kind: 'effect', icon: '' }]]);
const bounce = patchToRack(patchDoc, bounceModules, { 'effects/pitch_shifter': pitchShifter });
const bounced = await renderRack(bounce.doc, { sampleRate, processors: { 'effects/pitch_shifter': pitchShifter }, input: channels });
const bounceSame = bounced.every((c, k) => c.every((v, i) => v === channels[k][i]));
if (!bounceSame) throw new Error('patch bounce: a patch with its one module off did not play its input bit for bit');
report.patchBounce = { nodes: bounce.doc.nodes.length, sameAsInput: bounceSame };

// The factory stamps (plans/01 A4): Trance Pump ducks to -15 dB on the beat and is back at unity by 70% of it (a DC
// input at the default 120 BPM), and Acid Movement filters the e2e file to finite, audible output.
const beat = sampleRate / 2, one = new Float32Array(beat).fill(1);
const [pump] = await renderRack(stamps['trance-pump'].rack, { sampleRate, processors: {}, input: [one, one], events: [{ frame: 0, kind: 'play' }] });
const pumpDb = 20 * Math.log10(pump[0]), pumpBack = pump[Math.round(0.7 * beat)];
const [acid] = await renderRack(stamps['acid-movement'].rack, { sampleRate, processors: { 'filters/ladder_filter': ladderFilter }, input: channels, events: [{ frame: 0, kind: 'play' }] });
const acidRms = Math.sqrt(acid.reduce((e, v) => e + v * v, 0) / acid.length);
if (!(Math.abs(pumpDb + 15) < 0.01 && pumpBack === 1 && acid.every(Number.isFinite) && acidRms > 1e-3))
  throw new Error(`stamps: pump ${pumpDb} dB on the beat, ${pumpBack} at 70%; acid rms ${acidRms}`);
report.stamps = { pumpDb, pumpAt70: pumpBack, acidRms };

// Shaper facades (plans/01 A4): a volume shaper that a MIDI note restarts, ducking a DC input to 0 on the note and back
// to 1 half a beat later, and a width shaper whose low band is mono, which removes a 40 Hz side signal and keeps the
// input's 6 kHz one, both from the package's exports.
const shaperProcessors = { 'filters/linkwitz_riley_filter': linkwitzRileyFilter, 'modulators/envelope_follower': envelopeFollower };
const duckCurve = { format: 'defuss-curve', version: 1, domain: 'unipolar', rate: { beats: 1 }, points: [{ id: 'a', x: 0, y: 0, segment: 'line' }, { id: 'b', x: 0.5, y: 1, segment: 'hold' }] };
const long = new Float32Array(2 * beat).fill(1);
const [ducked] = await renderRack(volumeShaperRack({ curve: duckCurve, retrigger: { from: 'midi' } }), { sampleRate, processors: shaperProcessors, input: [long, long], events: [{ frame: beat / 2, kind: 'midi', node: 'keys', data: [0x90, 36, 100] }] });
const side = (hz) => Float32Array.from({ length: beat }, (_, i) => 0.5 * Math.sin((2 * Math.PI * hz * i) / sampleRate));
const sideRms = async (hz) => {
  const x = side(hz), [l] = await renderRack(widthShaperRack({ curve: duckCurve, bands: { crossovers: [150, 2000], ranges: [[0, 0], [1, 1], [1, 1]] } }), { sampleRate, processors: shaperProcessors, input: [x, x.map((v) => -v)] });
  const tail = l.subarray(beat / 2);
  return 20 * Math.log10(Math.sqrt(tail.reduce((e, v) => e + v * v, 0) / tail.length) / (0.5 / Math.SQRT2));
};
const shapers = { onNote: ducked[beat / 2], halfBeatLater: ducked[beat], low: await sideRms(40), high: await sideRms(6000) };
if (!(shapers.onNote === 0 && shapers.halfBeatLater > 0.999 && shapers.low < -40 && shapers.high > -0.05)) throw new Error(`shapers: ${JSON.stringify(shapers)}`);
report.shapers = shapers;

// A measured response (plans/01 A5): the package's parametric EQ bell of +6 dB at 1 kHz reads 6 dB at its center.
const bell = await measureResponse(parametricEq, { b1Type: 1, b1Frequency: 1000, b1Gain: 6, b1Q: 1 }, { sampleRate, frequencies: [1000, 50] });
if (!(Math.abs(bell.gainDb[0] - 6) < 0.05 && Math.abs(bell.gainDb[1]) < 0.05)) throw new Error(`measureResponse: ${[...bell.gainDb]}`);
report.response = { centerDb: bell.gainDb[0], farDb: bell.gainDb[1] };

// De-essing (plans/01 A5): a threshold learned from the e2e file through the high sibilance band's detector, and the
// band's delta, which with the processed output adds back up to the input.
const deessBand = { ...SIBILANCE.high, threshold: await learnThreshold(dynamicEq, SIBILANCE.high, channels, sampleRate) };
const deessed = await renderRack(dynamicEqRack([deessBand]), { sampleRate, processors: { 'effects/dynamic_eq': dynamicEq }, input: channels });
const removed = await renderRack(dynamicEqRack([deessBand], { delta: true }), { sampleRate, processors: { 'effects/dynamic_eq': dynamicEq }, input: channels });
const deltaError = channels[0].reduce((m, v, i) => Math.max(m, Math.abs(deessed[0][i] + removed[0][i] - v)), 0);
if (!(deessBand.threshold >= -60 && deessBand.threshold <= 0 && deltaError < 1e-6)) throw new Error(`de-essing: threshold ${deessBand.threshold}, delta error ${deltaError}`);
report.deess = { threshold: deessBand.threshold, deltaError };

// Time and space (plans/01 A6): the plate's measured decay against its setting (defuss_reverb's Classic Plate, from the
// defuss-reverb package DAP depends on), the gated reverb stamp on the e2e file, and a grid line at 100 BPM.
const plateIr = new Float32Array(4 * sampleRate);
plateIr[0] = 0.5;
const plateDecay = decayTime((await defussReverb.render({ sampleRate, input: [plateIr, plateIr], params: { mode: 0, decay: 1, wet: 1, gainMatch: 0, preDelay: 0 } }))[0], sampleRate);
const [gatedRoom] = await renderRack(gatedReverb.rack, { sampleRate, processors: { 'effects/reverb': reverb, 'effects/sidechain_gate': sidechainGate }, input: channels });
const line = gridFrame(new TempoMap([{ beat: 0, bpm: 100 }]), sampleRate, Math.round(0.149 * sampleRate), 0.25);
if (!(Math.abs(plateDecay - 1) < 0.15 && gatedRoom.every(Number.isFinite) && line === Math.round(0.15 * sampleRate))) throw new Error(`space: plate ${plateDecay} s, line ${line}`);
report.space = { plateDecay, line };
// Its MIDI map (ProcessorSpec.midi): a program change recalls a program, CC 91 sets the wet level.
const midiChanges = [...defussReverb.spec.midi([0xc0, 0]), ...defussReverb.spec.midi([0xb0, 91, 127])];
if (JSON.stringify(midiChanges) !== JSON.stringify([{ param: 'preset', value: 0 }, { param: 'wet', value: 1 }])) throw new Error(`reverb MIDI: ${JSON.stringify(midiChanges)}`);
report.reverbMidi = midiChanges;

// Mixing and samples (plans/01 A6, A7): the e2e file through a soloed mixer slot panned left, a tap tempo, and a looped
// cut of the file.
const mix = mixSlots([{ id: 'dry', from: 'input', level: 0.5, pan: -1, solo: true }, { id: 'other', from: 'input' }], 'output');
const [mixLeft, mixRight] = await renderRack({ nodes: mix.nodes, audio: mix.audio }, { sampleRate, processors: {}, input: channels });
const mixError = channels[0].reduce((m, v, i) => Math.max(m, Math.abs(mixLeft[i] - 0.5 * v)), 0);
const cutLength = prepareSample({ sampleRate, channels }, { start: 0.05, end: 0.15, loop: true }).channels[0].length;
const tapped = tapTempo([0, 0.5, 1, 1.5]);
if (!(mixError < 1e-6 && mixRight.every((v) => v === 0) && cutLength === Math.round(0.15 * sampleRate) - Math.round(0.05 * sampleRate) && Math.abs(tapped - 120) < 1e-9)) throw new Error(`mix: error ${mixError}, cut ${cutLength}, tapped ${tapped}`);
report.mix = { mixError, cutLength, tapped };

// Color readings (plans/01 A7): the saturator's harmonics and a noise preset's level and correlation.
const saturated = await harmonics(adaaSaturate, { drive: 12 }, { sampleRate });
const wash = stereoLevels(await noiseProducer.render({ sampleRate, frames: sampleRate, params: NOISE_PRESETS['mono wash'] }), Math.round(0.2 * sampleRate));
if (!(saturated.harmonicsDb[0] < -150 && saturated.harmonicsDb[1] > -30 && Math.abs(wash.rmsDb[0] + 30) < 0.3 && wash.correlation > 0.999)) throw new Error(`color: ${JSON.stringify({ saturated, wash })}`);
report.color = { thirdDb: saturated.harmonicsDb[1], washDb: wash.rmsDb[0] };

// Analysis as control (plans/01 A8): a held note from a constant 440 Hz reading, a floor learned from the file's first
// 50 ms, and a cached analysis run once for two asks.
const held = pitchControl(new Float32Array(8).fill(440), new Float32Array(8).fill(1), { sampleRate });
const floor = floorParams(learnFloor(channels, sampleRate, { inputId: 'e2e', to: 0.05 }), { sampleRate, inputId: 'e2e' });
const cache = new Map();
let analysisRuns = 0;
for (let k = 0; k < 2; k++) await cachedAnalysis(cache, { sampleRate, channels }, { name: 'e2e', version: 1 }, async () => ++analysisRuns);
if (!(Math.abs(held.note[0] * 127 - 69) < 1e-4 && floor.low <= 0 && analysisRuns === 1)) throw new Error(`analysis control: ${held.note[0] * 127}, ${floor.low}, ${analysisRuns}`);
report.analysisControl = { note: held.note[0] * 127, low: floor.low, analysisRuns };

// A rack file (.drack, plans/01 A3): a ladder filter on a preset the file hosts, one node with its own resonance over
// it; written, read back with the processors (so it compiles) and rendered as the same rack with the values inline.
const filePresets = { dark: { name: 'Dark', processor: 'filters/ladder_filter', params: { cutoff: 400, resonance: 0.2 } } };
const fileRack = { nodes: [{ id: 'f', kind: 'processor', processor: 'filters/ladder_filter', preset: 'dark', params: { resonance: 0.5 } }], audio: [{ from: 'input', to: 'f' }, { from: 'f', to: 'output' }] };
const rackText = await writeRackFile('Dark bus', fileRack, { presets: filePresets });
writeFileSync(join(outDir, 'dark-bus.drack'), rackText);
const rackFile = await readRackFile(rackText, { 'filters/ladder_filter': ladderFilter });
const resolved = rackOf(rackFile), inline = { ...fileRack, nodes: [{ id: 'f', kind: 'processor', processor: 'filters/ladder_filter', params: { cutoff: 400, resonance: 0.5 } }] };
const [fromFile] = await renderRack(resolved, { sampleRate, processors: { 'filters/ladder_filter': ladderFilter }, input: channels });
const [fromInline] = await renderRack(inline, { sampleRate, processors: { 'filters/ladder_filter': ladderFilter }, input: channels });
const rackFileSame = fromFile.length === fromInline.length && fromFile.every((v, i) => Object.is(v, fromInline[i]));
let rackFileRefused = '';
try { await readRackFile(rackText, {}); } catch (e) { rackFileRefused = e.message; } // compiled without its processor
if (!(rackFile.name === 'Dark bus' && rackFileSame && fromFile.some((v) => v !== 0) && rackFileRefused.includes('unknown processor filters/ladder_filter')))
  throw new Error(`rack file: name ${rackFile.name}, same ${rackFileSame}, refused '${rackFileRefused}'`);
report.rackFile = { name: rackFile.name, presets: Object.keys(rackFile.presets), sameAsInline: rackFileSame, refused: rackFileRefused };

// The defuss-va-synth instruments (src/instrument.ts), installed beside the package: a MIDI note sounds from its frame
// and not before; the Vaccine B, which boots only the user's firmware, asks for it.
const instruments = Object.fromEntries(instrumentsOf(everything).map((p) => [p.spec.name, p]));
report.instruments = {};
for (const [name, key] of [['la303', 45], ['ls101', 57], ['jl8000', 57]]) {
  const midi = [{ frame: 4800, bytes: Uint8Array.of(0x90, key, 100) }, { frame: 4800 + sampleRate / 4, bytes: Uint8Array.of(0x80, key, 0) }];
  const output = await instruments[name].render({ sampleRate, frames: sampleRate / 2, midi });
  writeFileSync(join(outDir, `${name}.wav`), encodeWav(sampleRate, output));
  const peakOf = (from, to) => Math.max(...output.map((c) => c.subarray(from, to).reduce((m, v) => Math.max(m, Math.abs(v)), 0)));
  report.instruments[name] = { before: peakOf(0, 4800), after: peakOf(4800, sampleRate / 2) };
  if (!(report.instruments[name].before < 1e-6 && report.instruments[name].after > 0.02)) throw new Error(`${name}: ${JSON.stringify(report.instruments[name])}`);
}
report.instruments.vaccine_b = await instruments.vaccine_b.render({ sampleRate, frames: 128 }).then(() => 'rendered', (e) => e.message);
if (!/needs your firmware image/.test(report.instruments.vaccine_b)) throw new Error(`vaccine_b without firmware: ${report.instruments.vaccine_b}`);

writeFileSync(join(outDir, 'e2e-offline.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report));
