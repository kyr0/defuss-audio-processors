// Type-level use of the published declarations (compiled with tsc --noEmit, never run).
// VERIFIED: make e2e compiles it with tsc --strict against the packed tarball.
import { decodeWav, encodeWav, graphInput, graphOutput, readWav, RingBuffer, writeWav, type Live, type MidiChange, type ParamEvent, type Recording, type ResetEvent } from 'defuss-audio-processors';
import { defussReverb } from 'defuss-audio-processors/effects/defuss_reverb';
import { dm909 } from 'defuss-audio-processors/producers/dm909';
import { render as renderSvf, spec } from 'defuss-audio-processors/filters/trapezoidal_svf';
import { create, type FFT } from 'defuss-audio-processors/analysis/fft';
import { yin } from 'defuss-audio-processors/analysis/yin';
import { sampleSource } from 'defuss-audio-processors/producers/sample_source';
import { combine, SungNotes, sungNotes, type CombinedResult, type SungResult } from 'defuss-audio-processors/analysis/sung_notes';
import {
  ChordGesture, learnProfile, rankAudio, rankNotes, rankWithProfile, type AudioRanking, type ChordProfile, type LabelledTake,
  type NotesRanking,
} from 'defuss-audio-processors/analysis/chords';
import { BasicPitch, basicPitch, FRAMES, NOTES, noteActivations, sliceActivation } from 'defuss-audio-processors/analysis/basic_pitch';
import {
  detectTaps, kickEvents, learnTaps, measureRoom, quantizeKicks, refineCountIn, TapDetector, type Clock, type Kick, type Tap,
  type TapProfile,
} from 'defuss-audio-processors/analysis/tapping';

export async function chain(context: AudioContext, input: Float32Array[]): Promise<Float32Array[]> {
  const events: ParamEvent[] = [{ frame: 0, param: 'cutoff', value: 500 }];
  const filtered = await renderSvf({ sampleRate: context.sampleRate, input, events });
  const source = await graphInput(context, { channels: 2 });
  const reverb: Live = await defussReverb.live(context, { input: source.rings, params: { decay: spec.params.length } });
  const changes: readonly MidiChange[] = defussReverb.spec.midi?.([0xb0, 91, 64]) ?? [];
  const kick: readonly MidiChange[] = dm909.spec.midi?.([0x99, 36, 100]) ?? [];
  await dm909.render({ sampleRate: context.sampleRate, frames: 4800, events: kick.map((c) => ({ frame: 0, ...c })) });
  for (const c of changes) reverb.control.set(c.param, c.value);
  const sink = await graphOutput(context, { rings: reverb.output });
  sink.node.connect(context.destination);
  new RingBuffer(reverb.input[0]!, Float32Array).push(filtered[0]!, filtered[0]!.length);
  reverb.control.ramp('decay', 4, context.sampleRate);
  return filtered;
}

// yin's two output channels and the FFT's views, typed as a consumer reads them.
export async function pitch(sampleRate: number, input: Float32Array): Promise<{ hz: number; confidence: number; spectrum: FFT }> {
  const [hz, confidence] = await yin.render({ sampleRate, input: [input], params: { fmin: 80, hop: 0.01 }, capacity: 0.05 });
  const spectrum = await create(1024);
  spectrum.time.set(input.subarray(0, 1024));
  spectrum.forward();
  return { hz: hz![hz!.length - 1]!, confidence: confidence![confidence!.length - 1]!, spectrum };
}

// A reset event between parameter events, and a recording swapped on a running sample player.
export async function swap(context: AudioContext, first: Recording, second: Recording): Promise<number> {
  const events: (ParamEvent | ResetEvent)[] = [{ frame: 0, param: 'transpose', value: 7 }, { frame: 4800, reset: true }];
  await sampleSource.render({ sampleRate: context.sampleRate, frames: 9600, sample: first, events });
  const player: Live = await sampleSource.live(context, { sample: first, capacity: 2 });
  return player.loadSample(second);
}

// The README's tap transcription: calibrate, detect, fit the count-in and quantize.
export async function transcribe(room: Float32Array, examples: Float32Array[], take: Float32Array, sampleRate: number) {
  const profile: TapProfile = await learnTaps(await measureRoom(room, sampleRate), examples);
  const raw: Tap[] = await detectTaps(take, profile);
  const clock: Clock | null = refineCountIn(raw.slice(0, 4).map((t) => t.time), raw.slice(4));
  if (!clock) return { raw, clock, profile };
  const kicks: Kick[] = quantizeKicks(raw.slice(4), clock, { division: 4 });
  return { raw, clock, profile, kicks, midi: kickEvents(kicks, sampleRate, clock.downbeat) };
}

// A live stream: blocks of any size in, the taps each one completes out, then the last one.
export async function stream(profile: TapProfile, blocks: Float32Array[]): Promise<Tap[]> {
  const detector = await TapDetector.open(profile);
  return [...blocks.flatMap((block) => detector.push(block)), ...detector.finish()];
}

// One singer spells a chord while the slot is held; overdubbed parts combine into one note set.
export async function sing(sampleRate: number, blocks: Float32Array[], other: Float32Array): Promise<CombinedResult> {
  const singer = await SungNotes.open({ sampleRate, band: 30 });
  for (const block of blocks) singer.push(block);
  const live: SungResult = singer.finish();
  return combine([live, await sungNotes(other, { sampleRate })]);
}

// A strum ranked whole and as a held gesture; sung notes named; a profile learned from labelled takes.
export async function chord(take: Recording, blocks: Float32Array[], sung: SungResult, labelled: { templates: LabelledTake[]; validation: LabelledTake[] }) {
  const whole: AudioRanking = await rankAudio(take, { engine: 'fusion', palette: 240 });
  const gesture = await ChordGesture.open({ sampleRate: take.sampleRate });
  for (const block of blocks) gesture.push(block);
  const held: AudioRanking = gesture.finish();
  const named: NotesRanking = rankNotes(sung.notes.map((n) => n.midi), { bass: sung.lowest, complete: true });
  const profile: ChordProfile = { ...(await learnProfile(labelled)), instrument: 'ukulele' };
  return { whole, held, named, profiled: await rankWithProfile(profile, take) };
}

// Basic Pitch on its own: a whole 2 s window's roll, a slice's floored mean, and an instance for a worker.
export async function notes(window: Float32Array, slice: Float32Array): Promise<{ roll: Float32Array; mean: Float32Array; model: BasicPitch }> {
  const roll = await noteActivations(window);
  if (roll.length !== FRAMES * NOTES) throw new Error('unexpected roll');
  return { roll, mean: await sliceActivation(slice), model: await basicPitch.create() };
}

// WAV files on disk in Node and Bun: read, decode and write with the package's own codec.
export async function wavFiles(path: string): Promise<Recording> {
  const take: Recording = await readWav(path);
  const bytes: Uint8Array = encodeWav(take.sampleRate, take.channels);
  await writeWav(`${path}.copy.wav`, take.sampleRate, take.channels);
  return decodeWav(bytes);
}
