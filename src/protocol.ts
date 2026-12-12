/** processorOptions of the three worklet processors and the DSP processor's port messages; live.ts builds them and
 * worklet.ts reads them. VERIFIED: `make lint` typechecks both sides against these types. */

import type { Recording } from './engine.ts';
import type { ModOptions, ParamRange } from './modulation.ts';
import type { RackEvent, RackPlan, ReplaceOptions } from './rack.ts';

export const DSP = 'dap-processor';
export const GRAPH_INPUT = 'dap-graph-input';
export const GRAPH_OUTPUT = 'dap-graph-output';
export const RACK = 'dap-rack';
export const RACK_COURIER = 'dap-rack-courier';
/** The rack processor's status slot holding the revision playing (RackSlot.playing); slot 0 holds the frames played. */
export const RACK_PLAYING = 1;

export interface DspOptions {
  module: WebAssembly.Module;
  channels: number;
  capacity: number;
  /** [param id, value] pairs applied before the first sample. */
  params: [number, number][];
  input: SharedArrayBuffer[];
  output: SharedArrayBuffer[];
  control: SharedArrayBuffer;
  status: SharedArrayBuffer;
  /** The recording a processor plays (sample_source), copied in by the worklet before the first quantum. */
  sample?: Recording;
}

/** Live.loadSample → DSP processor port: a recording to load between two quanta. Its channels' buffers are
 * transferred, so the audio thread receives them without copying. */
export interface SampleMessage {
  sample: Recording;
}

/** Live.modulate → DSP processor port: from the next quantum, parameter `id` follows its set value moved by the latest
 * value of `ring` (one Float32 channel) in the parameter's scale; a null ring ends that and restores the set value.
 * `base` is the parameter's value at creation, which the engine uses only while no set has reached it. No reply. */
export interface ModulateMessage {
  modulate: { id: number; ring: SharedArrayBuffer | null; base: number; range: ParamRange; options?: ModOptions };
}

/** DSP processor port → Live.loadSample, one per SampleMessage and in their order: the frame (engine position) from
 * which the new recording plays, or why the engine rejected it. */
export type SampleReply = { frame: number; error?: undefined } | { error: string };

/** liveRack → rack processor: the compiled plan (src/rack.ts), events queued before the first quantum, the status. */
export interface RackProcessorOptions {
  /** The rack's key among the racks of its AudioWorkletGlobalScope, for RackCourierOptions.rack. */
  key: number;
  plan: RackPlan;
  events: RackEvent[];
  status: SharedArrayBuffer;
  /** Float32 peaks, each node's meter channels in plan order (meterChannels): the worklet raises them every quantum,
   * the main thread reads and zeroes them. */
  meters: SharedArrayBuffer;
  /** Float32 readings, each node's telemetry in plan order (telemetryOf), raised by the worklet every quantum to the
   * largest reading, read and zeroed by the main thread. */
  telemetry: SharedArrayBuffer;
}

/** LiveRack.replace → a courier node's processor, which hands it to rack `rack` (RackSlot.replace); the rack replies
 * on its own port with RackReply `id`. Why a courier node rather than a port message: Chromium cannot deserialize a
 * WebAssembly.Module posted to an AudioWorklet port (a messageerror; a SharedArrayBuffer posted alongside arrives),
 * while processorOptions carry one, as they carry a rack's first plan. VERIFIED: make e2e probe, 2026-12-10. */
export interface RackCourierOptions {
  rack: number;
  id: number;
  plan: RackPlan;
  options: ReplaceOptions;
  /** The new rack's meter and telemetry memory (as RackProcessorOptions'), written once it plays. */
  meters: SharedArrayBuffer;
  telemetry: SharedArrayBuffer;
}

/** liveRack → rack processor port: events to queue (RackEvent frames are program frames). */
export interface RackMessage {
  id: number;
  events: RackEvent[];
}
/** The reply to a RackMessage or a RackCourierOptions: for events, whether they were taken, all or none; for a
 * replacement, its ReplaceResult. */
export interface RackReply {
  id: number;
  ok: boolean;
  error?: string;
  revision?: number;
  frame?: number;
}

export interface GraphInputOptions {
  rings: SharedArrayBuffer[];
  status: SharedArrayBuffer;
}

export interface GraphOutputOptions {
  rings: SharedArrayBuffer[];
  /** Frames that must be queued before playback starts or resumes after an underrun. */
  prefill: number;
  status: SharedArrayBuffer;
}
