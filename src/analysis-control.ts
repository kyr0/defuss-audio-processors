/** Analysis as control (plans/01-existing-processors-20261210-bfd26955.md A8): `pitchControl` turns yin's outputs into
 * a note signal in [0, 1] with a voiced indicator, holding the last voiced note; `learnFloor` captures a follower's
 * floor from a quiet span of a named input, and `floorParams` applies it only to that input at that rate;
 * `prefilteredFollower` puts a highpass and a lowpass before an envelope follower in a rack.
 * Why a note in [0, 1] as MidiControl's: a cable's amount and range map it into any parameter, and a pitch sung and a
 * key played then drive a parameter alike.
 * VERIFIED: tests/analysis-control.test.ts. */
import type { AudioCable, RackNode } from './rack.ts';
import { stereoLevels } from './response.ts';

export interface PitchControlOptions {
  sampleRate: number;
  /** yin's confidence at or above which a frame is voiced (default 0.8). */
  confidence?: number;
  /** Seconds the last voiced note holds through unvoiced frames before the fallback (default: for good). */
  hold?: number;
  /** The MIDI note before the first voiced frame and after the hold (default 60). */
  fallback?: number;
}

/** From yin's frequency and confidence outputs: per frame the note (MIDI note / 127, fractional: 69 + 12 log2(hz /
 * 440)) and whether the frame is voiced (1) or not (0). An unvoiced frame (confidence under the threshold, or no
 * frequency) keeps the last voiced note for `hold` seconds, then the fallback. */
export function pitchControl(hz: Float32Array, confidence: Float32Array, o: PitchControlOptions): { note: Float32Array; voiced: Float32Array } {
  const min = o.confidence ?? 0.8, hold = Math.round((o.hold ?? Infinity) * o.sampleRate), fallback = (o.fallback ?? 60) / 127;
  if (!(min > 0 && min <= 1)) throw new RangeError('pitchControl: a confidence from 0 to 1');
  const note = new Float32Array(hz.length), voiced = new Float32Array(hz.length);
  let last = fallback, since = Infinity;
  for (let i = 0; i < hz.length; i++) {
    if (hz[i]! > 0 && confidence[i]! >= min) {
      last = (69 + 12 * Math.log2(hz[i]! / 440)) / 127;
      since = 0;
      voiced[i] = 1;
    } else since++;
    note[i] = since <= hold ? last : fallback;
  }
  return { note, voiced };
}

/** A follower's floor learned from a quiet span: its level, and the input and rate it was learned on. */
export interface FloorCalibration {
  floorDb: number;
  sampleRate: number;
  inputId: string;
}

/** The floor of `input` (a named source, such as a microphone's device id) over [from, to) seconds: the louder
 * channel's RMS level in dBFS. */
export function learnFloor(input: readonly Float32Array[], sampleRate: number, o: { inputId: string; from?: number; to?: number }): FloorCalibration {
  const a = Math.round((o.from ?? 0) * sampleRate), b = o.to === undefined ? input[0]!.length : Math.round(o.to * sampleRate);
  if (!(a >= 0 && b > a && b <= input[0]!.length)) throw new RangeError('learnFloor: a span inside the input');
  const { rmsDb } = stereoLevels(input.map((x) => x.subarray(a, b)));
  return { floorDb: Math.max(-100, ...rmsDb), sampleRate, inputId: o.inputId };
}

/** envelope_follower's `low` from a calibration: the floor plus `margin` dB (default 6), so the quiet span reads 0.
 * A calibration learned on another input or at another rate no longer holds: changing the microphone invalidates it. */
export function floorParams(calibration: FloorCalibration, now: { sampleRate: number; inputId: string; margin?: number }): { low: number } {
  if (calibration.inputId !== now.inputId || calibration.sampleRate !== now.sampleRate)
    throw new RangeError(`floorParams: learned on ${calibration.inputId} at ${calibration.sampleRate} Hz, not ${now.inputId} at ${now.sampleRate} Hz; learn the floor again`);
  return { low: Math.min(0, Math.max(-100, calibration.floorDb + (now.margin ?? 6))) };
}

/** An envelope follower `id` hearing `from` through an optional highpass and lowpass (trapezoidal_svf, Hz), so it
 * follows one band: a kick's lows, a hi-hat's highs. `params` are the follower's. */
export function prefilteredFollower(id: string, from: string, o: { highpass?: number; lowpass?: number; params?: Readonly<Record<string, number>> } = {}): { nodes: RackNode[]; audio: AudioCable[] } {
  const nodes: RackNode[] = [], audio: AudioCable[] = [];
  let at = from;
  for (const [name, mode, cutoff] of [['highpass', 1, o.highpass], ['lowpass', 0, o.lowpass]] as const) {
    if (cutoff === undefined) continue;
    nodes.push({ id: `${id}.${name}`, kind: 'processor', processor: 'filters/trapezoidal_svf', params: { mode, cutoff } });
    audio.push({ from: at, to: `${id}.${name}` });
    at = `${id}.${name}`;
  }
  nodes.push({ id, kind: 'processor', processor: 'modulators/envelope_follower', params: { ...o.params } });
  audio.push({ from: at, to: id });
  return { nodes, audio };
}
