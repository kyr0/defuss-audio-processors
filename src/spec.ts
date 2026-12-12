/** Processor descriptions and the control helpers that need only a spec. Ramps are built here, on the producer side,
 * so the C cores carry no per-parameter smoothing. VERIFIED: tests/runtime.test.ts checks ramp's frames and exact
 * final value. */

/** One parameter of a processor. Its index in `ProcessorSpec.params` is its id in the Wasm module and on the
 * control ring. The Wasm module clamps every value to [min, max]. */
export interface ParamSpec {
  readonly name: string;
  readonly default: number;
  readonly min: number;
  readonly max: number;
  readonly unit?: string;
  /** Names of the integer values of an enumerated parameter, starting at 0. */
  readonly values?: readonly string[];
}

/** What a module's controls are made from: its name and parameters (a processor's spec, or the spec of a module that
 * runs on the main thread, such as a recorder). */
export type ControlSpec = Pick<ProcessorSpec, 'name' | 'params'> & Partial<Pick<ProcessorSpec, 'capacity'>>;

/** A reading a processor keeps about its own work (plans/01-existing-processors-20261210-bfd26955.md A3 telemetry):
 * the largest value since it was last read (`fold` max, the default) or the sum (`fold` sum: a count of events), kept
 * by the module itself (wasm/abi.h dap_telemetry), never estimated by a host; it starts at 0 after each read. */
export interface TelemetrySpec {
  readonly name: string;
  readonly unit: string;
  readonly fold?: 'max' | 'sum';
}

/** Static description of a processor module. */
export interface ProcessorSpec {
  readonly name: string;
  /** Location of the module's Wasm binary; absent for an instrument of another package (src/instrument.ts), which
   * runs in that package's own engine. */
  readonly wasm?: URL;
  readonly params: readonly ParamSpec[];
  /** Fixed input channel count (a reverb takes 1, a generator 0); omitted = one input per channel. */
  readonly inputs?: number;
  /** Fixed output channel count (a reverb gives 2); omitted = one output per channel. A generator must set it. */
  readonly outputs?: number;
  /** Buffer the instance allocates once, in seconds (the longest delay or predelay). Fixed for the instance's life. */
  readonly capacity?: { readonly name: string; readonly default: number; readonly max: number };
  /** Frames the output lags the input (its lookahead or FFT frame) for a rate, initial parameters and capacity
   * (seconds); omitted = 0. A rack delays the other paths by it (src/rack.ts). A latency a parameter sets is the
   * one at the parameters given. */
  readonly latency?: (sampleRate: number, params: Readonly<Record<string, number>>, capacity: number) => number;
  /** The readings the module keeps, in its order; omitted = none. */
  readonly telemetry?: readonly TelemetrySpec[];
  /** The module's own MIDI map: the parameter changes one MIDI message makes (a program change recalls a preset, a
   * controller moves a parameter), none for a message it ignores; omitted = no map of its own (a producer's notes go
   * through src/midi/voice.ts). Pure, so a host runs it on the main thread and sets the changes at the message's time.
   * Why on the spec rather than in the Wasm: the module already takes these parameters on exact frames, and the
   * MIDI is already on the main thread (src/midi/voice.ts says the same of the voices). */
  readonly midi?: (data: ArrayLike<number>) => readonly MidiChange[];
}

/** A parameter change a MIDI message makes (ProcessorSpec.midi). */
export interface MidiChange {
  readonly param: string;
  readonly value: number;
}

/** A parameter change at an absolute frame of the processor's input stream. */
export interface ParamEvent {
  readonly frame: number;
  readonly param: string;
  readonly value: number;
  /** Absent: `reset` marks a ResetEvent. */
  readonly reset?: never;
}

/** "Clear all internal state" (filter memory, delay lines, reverb tail) at an absolute frame of the input stream, as
 * `Control.reset` does live; parameters keep their values. A shape of its own rather than a reserved parameter name,
 * so no processor's parameter can collide with it and a typo in a name stays an "unknown parameter" error. Events on
 * one frame apply in array order: a reset listed after a note-on of its frame cancels that note-on. */
export interface ResetEvent {
  readonly frame: number;
  readonly reset: true;
  readonly param?: never;
  readonly value?: never;
}

/** Control record code for "clear all internal state" (filter memory, delay lines, reverb tail). */
export const RESET = -1;

/** Resolves a parameter name to its id, rejecting unknown names and non-finite values. */
export function paramId(spec: Pick<ProcessorSpec, 'name' | 'params'>, name: string, value: number): number {
  const id = spec.params.findIndex((p) => p.name === name);
  if (id < 0) throw new RangeError(`${spec.name}: unknown parameter "${name}"`);
  if (!Number.isFinite(value)) throw new RangeError(`${spec.name}.${name}: value ${value} is not finite`);
  return id;
}

/** Events that step `param` from `from` to `to` across `frames` frames starting at `start`, one every `step` frames.
 * Ramps are a control-plane feature: the DSP core only ever sees sample-accurate steps. */
export function ramp(param: string, from: number, to: number, start: number, frames: number, step = 32): ParamEvent[] {
  if (!(frames > 0) || !(step >= 1)) throw new RangeError('ramp: frames and step must be positive');
  const events: ParamEvent[] = [];
  for (let t = 0; t < frames; t += step) events.push({ frame: start + t, param, value: from + ((to - from) * t) / frames });
  events.push({ frame: start + frames, param, value: to });
  return events;
}
