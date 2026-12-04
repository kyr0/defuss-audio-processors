// Type-level use of the published declarations (compiled with tsc --noEmit, never run).
// VERIFIED: make e2e compiles it with tsc --strict against the packed tarball.
import { graphInput, graphOutput, RingBuffer, type Live, type ParamEvent, type Recording, type ResetEvent } from 'defuss-audio-processors';
import { plate } from 'defuss-audio-processors/effects/plate';
import { render as renderSvf, spec } from 'defuss-audio-processors/filters/trapezoidal_svf';
import { create, type FFT } from 'defuss-audio-processors/analysis/fft';
import { yin } from 'defuss-audio-processors/analysis/yin';
import { sampleSource } from 'defuss-audio-processors/producers/sample_source';
import {
  detectTaps, kickEvents, learnTaps, measureRoom, quantizeKicks, refineCountIn, TapDetector, type Clock, type Kick, type Tap,
  type TapProfile,
} from 'defuss-audio-processors/analysis/tapping';

export async function chain(context: AudioContext, input: Float32Array[]): Promise<Float32Array[]> {
  const events: ParamEvent[] = [{ frame: 0, param: 'cutoff', value: 500 }];
  const filtered = await renderSvf({ sampleRate: context.sampleRate, input, events });
  const source = await graphInput(context, { channels: 1 });
  const reverb: Live = await plate.live(context, { input: source.rings, params: { decay: spec.params.length } });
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

// The README's tap transcription: calibrate, detect, fit the count-in, quantize, and stream a live take.
export async function transcribe(room: Float32Array, examples: Float32Array[], take: Float32Array, sampleRate: number): Promise<{ raw: Tap[]; clock: Clock | null; profile: TapProfile; kicks?: Kick[]; midi?: { frame: number; bytes: Uint8Array }[] }> {
  const profile = await learnTaps(await measureRoom(room, sampleRate), examples);
  const raw = await detectTaps(take, profile);
  const clock = refineCountIn(raw.slice(0, 4).map((t) => t.time), raw.slice(4));
  if (!clock) return { raw, clock, profile };
  const kicks = quantizeKicks(raw.slice(4), clock, { division: 4 });
  const detector = await TapDetector.open(profile);
  const live: Tap[] = [...detector.push(take.subarray(0, 128)), ...detector.finish()];
  return { raw: live.length ? live : raw, clock, profile, kicks, midi: kickEvents(kicks, sampleRate, clock.downbeat) };
}
