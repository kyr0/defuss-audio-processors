/** A headless rack (plans/01-existing-processors-20261210-bfd26955.md A3): processors, audio-rate gains, drawn curves
 * and step patterns on a musical clock, joined by audio cables (summed at an input) and modulation cables (summed per
 * parameter), compiled once into one order with plugin delay compensation, then run block by block.
 * Two steps: `compileRack` checks the document, sorts it and compiles the Wasm modules on the main thread, giving a
 * plan of plain data (structured-cloneable, so an AudioWorklet can receive it); `PreparedRack.fromPlan` instantiates
 * it anywhere and runs it with `enqueue` and `processInto`. `renderRack` does both and renders offline. `RackSlot`
 * replaces a playing rack with another while sound continues (compare-and-swap on a revision, a crossfade on a frame).
 * Compensation: each node's input arrives `arrival` frames after the program, the largest of its sources' arrival
 * plus latency (ProcessorSpec.latency), and every cable into it is delayed by the difference, so the audio, the key
 * and the modulation of a node meet on the same program frame; the output's arrival is the rack's latency.
 * Why delays on cables rather than on nodes: a source feeding two targets of different arrival needs two delays.
 * Why a gain node of the rack's own: its loop multiplies by a gain per sample, so a curve or an oscillator moves it at
 * audio rate (amplitude modulation without the images of a 64-frame hold); a Wasm parameter takes the engine's
 * 64-frame modulation steps (MOD_STEP).
 * Events: a base change, a reset or a bypass at program frame f reaches its node at f plus its arrival, with the
 * audio it belongs to; clock commands apply at their program frame. A batch is taken whole or refused.
 * VERIFIED: tests/rack.test.ts. */

import { MusicalClock, TempoMap, type ClockCommand, type Span, type TempoSegment } from './clock.ts';
import { bakeCurve, lookupCurve, type BakedCurve, type Curve } from './curve.ts';
import { Engine, type Recording } from './engine.ts';
import { modulated, MOD_STEP, toTurn, type ParamRange } from './modulation.ts';
import { capacitySeconds, load, sampleCapacity } from './offline.ts';
import { paramId, RESET, type ProcessorSpec, type TelemetrySpec } from './spec.ts';
import { MidiControl, type MidiFilter } from './midi/control.ts';
import { checkSteps, stepSignal, type StepPattern } from './steps.ts';

/** The rack's stereo input and output, as cable ends. */
export const RACK_INPUT = 'input', RACK_OUTPUT = 'output';
/** A gain node's range, and a width node's. */
const GAIN_RANGE: ParamRange = { min: -4, max: 4, scale: { kind: 'linear' } };
const WIDTH_RANGE: ParamRange = { min: 0, max: 4, scale: { kind: 'linear' } };
const PAN_RANGE: ParamRange = { min: -1, max: 1, scale: { kind: 'linear' } };
/** A gain node's glide to a new base, seconds (plans/01 A7: input gains move over 5 to 10 ms). */
const GAIN_GLIDE = 0.005;
/** Bypass crossfade, seconds. */
const BYPASS_FADE = 0.005;

export type RackNode =
  /** A processor by its export path ("effects/pitch_shifter"), found in `RackOptions.processors`. `preset` names a
   * preset of a rack file (src/rack-file.ts), whose parameters `rackOf` puts under `params`; compileRack takes only
   * resolved nodes. `sample` names a recording of `RackOptions.assets` the processor plays (sample_source), loaded
   * before the first sample; without `capacity` the processor is sized to it. */
  | { id: string; kind: 'processor'; processor: string; params?: Readonly<Record<string, number>>; capacity?: number; bypass?: boolean; sync?: Readonly<Record<string, TempoSync>>; preset?: string; sample?: string }
  /** Stereo audio times `gain` (linear, -4 to 4, default 1), per sample. A base event glides to its value along a
   * smoothstep over `glide` seconds (0 to 1, default 0.005; 0 steps on the event's frame), so a level change does not click. */
  | { id: string; kind: 'gain'; gain?: number; glide?: number }
  /** Stereo width per sample (plans/01 A4, Width Shaper): with M = (L + R) / 2 and S = (L - R) / 2 the output is
   * L' = M + w S, R' = M - w S, `width` w from 0 (mono) through 1 (unchanged, the input copied bit for bit) to 4; base
   * events glide as a gain node's, and cables move it at audio rate. */
  | { id: string; kind: 'width'; width?: number; glide?: number }
  /** Stereo balance per sample (plans/01 A7, mixer slots): `pan` p from -1 (left) to 1 (right); the far side falls
   * along a quarter sine, cos(|p| pi / 2), to silence at -1 and 1, the near side stays at 1, so the centre copies its
   * input bit for bit and a mono source panned keeps its level on the near side. Base events glide and cables move it as a gain node's. */
  | { id: string; kind: 'pan'; pan?: number; glide?: number }
  /** A drawn curve played on the rack's clock: a control signal, left (channel 0) and right (channel 1). */
  | { id: string; kind: 'curve'; curve: Curve; sync?: CurveSync }
  /** A step pattern played on the rack's clock: a gate level as a control signal (channel 0). */
  | { id: string; kind: 'steps'; pattern: StepPattern }
  /** MIDI that `midi` events bring, as four control signals (src/midi/control.ts): gate, note, velocity and the
   * filter's controller, each in [0, 1]. */
  | { id: string; kind: 'midi'; filter?: MidiFilter };

/** How a curve node's phase moves (plans/01-existing-processors-20261210-bfd26955.md A2): `project` (the default)
 * follows the playhead, so a seek or a loop jumps with it and a stopped transport holds; `free` advances on the stream
 * clock whatever the transport does; `oneshot` waits for a trigger, plays the curve once from its start and holds its
 * end value. A `trigger` event restarts a free or one-shot curve from phase 0. In free and one-shot modes a rate in
 * beats advances at the tempo of each frame, and `phase` and `stereoPhase` shift a free curve only. */
export type CurveSync = 'project' | 'free' | 'oneshot';

/** A parameter the rack's tempo sets (plans/01-existing-processors-20261210-bfd26955.md A6): `beats` long in seconds
 * (unit 's', the default: a delay time) or once per `beats` in Hz (a delay's frequency, an LFO's rate), from the tempo
 * at the start of every 64 frames, so a dotted eighth (0.75) is 0.375 s at 120 BPM and follows a tempo ramp. */
export interface TempoSync {
  beats: number;
  unit?: 's' | 'Hz';
}

/** Audio from a node's output (or the rack's input) into a node's `in` or `key` input (or the rack's output). */
export interface AudioCable {
  from: string;
  to: string;
  port?: 'in' | 'key';
  /** The first of the two source channels taken (default 0): 2 takes a crossover's high band, channels 2 and 3. */
  channel?: number;
}

/** A control signal from a node's output channel (or the rack's input channel) moving a parameter by `amount` of
 * its knob's turn in `range` (default the parameter's range, linear). */
export interface ModCable {
  from: string;
  channel?: number;
  to: string;
  param: string;
  amount: number;
  range?: ParamRange;
  /** How the source's value is read before the amount (plans/01 A4): as it is (the default); `signed`, a unipolar
   * source u in [0, 1] as 2u - 1, so it moves the parameter both ways; `unsigned`, a bipolar source s in [-1, 1] as
   * (s + 1) / 2. */
  map?: 'signed' | 'unsigned';
  /** How the parameter takes it (modulation.ts ModOptions, requested 2026-12-12): a value cable carries a value in the
   * parameter's own units, which sets the parameter at amount 1 (an arp's notes into an oscillator's note); an event
   * cable fires an event parameter of a processor (an envelope's gate) when it rises to 0.5, and for a gate ends it
   * when it falls. Cables on one parameter are all event cables or none. */
  mode?: 'value' | 'event';
}

/** A control signal from a node's output channel that restarts a free or one-shot curve node each time it rises to
 * `threshold` (default 0.5), from below `rearm` (default half the threshold), so a value hovering at the threshold
 * fires once: a midi node's gate retriggers a curve on each note, an envelope follower on each hit of its input. */
export interface TriggerCable {
  from: string;
  channel?: number;
  to: string;
  threshold?: number;
  rearm?: number;
}

export interface RackDoc {
  nodes: readonly RackNode[];
  audio: readonly AudioCable[];
  mod?: readonly ModCable[];
  triggers?: readonly TriggerCable[];
  /** The clock's tempo map (default 120 BPM). */
  tempo?: readonly TempoSegment[];
}

/** What a rack does at a program frame; events on one frame apply in their order. */
export type RackEvent =
  | { frame: number; kind: 'base'; node: string; param: string; value: number }
  | { frame: number; kind: 'reset'; node: string }
  /** Bypass on or off: a 5 ms smoothstep crossfade between the processed audio and the input delayed by the node's latency. */
  | { frame: number; kind: 'bypass'; node: string; on: boolean }
  /** A MIDI message for a midi node, on its frame. A reset of a midi node ends every note held. */
  | { frame: number; kind: 'midi'; node: string; data: readonly number[] }
  /** Restarts a free or one-shot curve node from phase 0 on its frame. */
  | { frame: number; kind: 'trigger'; node: string }
  /** Replaces a curve node's curve on its frame, every point at once (plans/01 A2): a hard step by default, or a linear
   * crossfade over `fade` seconds (for a curve that drives an audio gain). A baked curve (bakeCurve) is taken as it
   * is, so a host can bake off the audio thread; liveRack does. */
  | { frame: number; kind: 'curve'; node: string; curve: Curve | BakedCurve; fade?: number }
  | ClockCommand;

export interface RackOptions {
  sampleRate: number;
  /** The processors a document may name, by export path: `{ 'effects/pitch_shifter': pitchShifter }`. */
  processors: Readonly<Record<string, { readonly spec: ProcessorSpec }>>;
  /** The longest block `processInto` takes (default 256). */
  maxBlockFrames?: number;
  /** false leaves out the delay compensation (for comparisons): every cable then delays by 0. */
  compensate?: boolean;
  /** Recordings a processor node names by `sample` (plans/01 A3, assets), by id. */
  assets?: Readonly<Record<string, Recording>>;
}

/** A node of a plan: its index is its place in the order. */
export interface PlanNode {
  id: string;
  kind: 'input' | 'output' | 'processor' | 'gain' | 'width' | 'pan' | 'curve' | 'steps' | 'midi';
  /** Output channels. */
  outs: number;
  /** Audio input channels: 0, 1, 2 or 4. */
  ins: number;
  latency: number;
  arrival: number;
  processor?: {
    module: WebAssembly.Module;
    /** Channels the engine is created with, as render does. */
    channels: number;
    /** Capacity in seconds. */
    capacity: number;
    /** Initial values by parameter id. */
    params: [number, number][];
    names: string[];
    defaults: number[];
    bypass: boolean;
    /** Tempo-synced parameters: id, beats, and whether in Hz. */
    sync: [number, number, boolean][];
    /** The readings its core keeps (ProcessorSpec.telemetry). */
    telemetry: TelemetrySpec[];
    /** The recording it plays, loaded when its engine is built. */
    sample?: Recording;
  };
  /** A gain node's gain, a width node's width. */
  gain?: number;
  /** A gain or width node's glide, frames. */
  glide?: number;
  curve?: BakedCurve;
  pattern?: StepPattern;
  filter?: MidiFilter;
  sync?: CurveSync;
}

/** A cable of a plan between node indices: source channels added into target channels, delayed and scaled. */
export interface PlanCable {
  from: number;
  to: number;
  delay: number;
  channels: number[];
  into: number[];
  gain: number;
  /** A modulation cable's parameter (a gain or width node's is 0) and range; absent for audio. */
  param?: number;
  range?: ParamRange;
  /** Added to the cable's contribution (a mapped modulation cable: `signed` reads u as 2u - 1). */
  offset?: number;
  /** A value or event modulation cable (ModCable.mode). */
  mode?: 'value' | 'event';
  /** A trigger cable's threshold and rearm level. */
  threshold?: number;
  rearm?: number;
}

/** A compiled rack: plain data, so it can be posted to an AudioWorklet. */
export interface RackPlan {
  sampleRate: number;
  maxBlockFrames: number;
  outputLatencyFrames: number;
  tempo: TempoSegment[];
  nodes: PlanNode[];
  audio: PlanCable[];
  mod: PlanCable[];
  triggers: PlanCable[];
}

const fail = (why: string): never => {
  throw new RangeError(`rack: ${why}`);
};

/** Channels a node's meter reads: its outputs, two for the rack's output. */
export const meterChannels = (node: PlanNode): number => (node.kind === 'output' ? 2 : node.outs);
/** The readings a node reports (PreparedRack.telemetry): its processor's, none for other nodes. */
export const telemetryOf = (node: PlanNode): readonly TelemetrySpec[] => node.processor?.telemetry ?? [];

/** Checks `doc`, sorts it, computes each node's latency and arrival, and compiles its Wasm modules. */
export async function compileRack(doc: RackDoc, options: RackOptions): Promise<RackPlan> {
  const { sampleRate } = options, block = options.maxBlockFrames ?? 256, compensate = options.compensate ?? true;
  if (!(sampleRate > 0)) fail(`sample rate ${sampleRate}`);
  if (!(Number.isInteger(block) && block >= 1 && block <= 8192)) fail(`maxBlockFrames ${block} outside 1 to 8192`);
  interface Draft extends PlanNode { spec?: ProcessorSpec; source: RackNode | null }
  const drafts = new Map<string, Draft>();
  const add = (d: Draft) => {
    if (drafts.has(d.id)) fail(`two nodes are called ${d.id}`);
    drafts.set(d.id, d);
  };
  add({ id: RACK_INPUT, kind: 'input', outs: 2, ins: 0, latency: 0, arrival: 0, source: null });
  add({ id: RACK_OUTPUT, kind: 'output', outs: 0, ins: 2, latency: 0, arrival: 0, source: null });
  for (const node of doc.nodes) {
    if (typeof node.id !== 'string' || !node.id) fail('a node needs an id');
    if (node.kind === 'processor') {
      const spec = options.processors[node.processor]?.spec ?? fail(`node ${node.id}: unknown processor ${node.processor}`);
      if (node.preset !== undefined) fail(`node ${node.id}: preset ${node.preset} is not resolved (rackOf resolves a rack file's presets)`);
      const ins = spec.inputs ?? 2;
      if (![0, 1, 2, 4].includes(ins)) fail(`node ${node.id}: ${spec.name} takes ${ins} input channels; a rack joins 0, 1, 2 or 4`);
      for (const [name, value] of Object.entries(node.params ?? {})) paramId(spec, name, value);
      for (const [name, s] of Object.entries(node.sync ?? {})) {
        paramId(spec, name, 0);
        if (!(Number.isFinite(s.beats) && s.beats > 0) || !(s.unit === undefined || s.unit === 's' || s.unit === 'Hz')) fail(`node ${node.id}: sync of ${name} needs beats above 0 and unit s or Hz`);
        if (node.params?.[name] !== undefined) fail(`node ${node.id}: ${name} is both set and synced to the tempo`);
      }
      const capacity = capacitySeconds(spec, node.capacity);
      const latency = spec.latency?.(sampleRate, node.params ?? {}, capacity) ?? 0;
      add({ id: node.id, kind: 'processor', outs: spec.outputs ?? 2, ins, latency, arrival: 0, spec, source: node });
    } else if (node.kind === 'gain') {
      if (!(node.gain === undefined || (Number.isFinite(node.gain) && Math.abs(node.gain) <= 4))) fail(`node ${node.id}: gain outside [-4, 4]`);
      if (!(node.glide === undefined || (Number.isFinite(node.glide) && node.glide >= 0 && node.glide <= 1))) fail(`node ${node.id}: glide outside 0 to 1 s`);
      add({ id: node.id, kind: 'gain', outs: 2, ins: 2, latency: 0, arrival: 0, gain: node.gain ?? 1, glide: Math.round((node.glide ?? GAIN_GLIDE) * sampleRate), source: node });
    } else if (node.kind === 'width') {
      if (!(node.width === undefined || (Number.isFinite(node.width) && node.width >= 0 && node.width <= 4))) fail(`node ${node.id}: width outside [0, 4]`);
      if (!(node.glide === undefined || (Number.isFinite(node.glide) && node.glide >= 0 && node.glide <= 1))) fail(`node ${node.id}: glide outside 0 to 1 s`);
      add({ id: node.id, kind: 'width', outs: 2, ins: 2, latency: 0, arrival: 0, gain: node.width ?? 1, glide: Math.round((node.glide ?? GAIN_GLIDE) * sampleRate), source: node });
    } else if (node.kind === 'pan') {
      if (!(node.pan === undefined || (Number.isFinite(node.pan) && Math.abs(node.pan) <= 1))) fail(`node ${node.id}: pan outside [-1, 1]`);
      if (!(node.glide === undefined || (Number.isFinite(node.glide) && node.glide >= 0 && node.glide <= 1))) fail(`node ${node.id}: glide outside 0 to 1 s`);
      add({ id: node.id, kind: 'pan', outs: 2, ins: 2, latency: 0, arrival: 0, gain: node.pan ?? 0, glide: Math.round((node.glide ?? GAIN_GLIDE) * sampleRate), source: node });
    } else if (node.kind === 'curve') {
      const sync = node.sync ?? 'project';
      if (sync !== 'project' && sync !== 'free' && sync !== 'oneshot') fail(`node ${node.id}: sync is project, free or oneshot`);
      add({ id: node.id, kind: 'curve', outs: 2, ins: 0, latency: 0, arrival: 0, curve: bakeCurve(node.curve, 1e-5), sync, source: node });
    }
    else if (node.kind === 'steps') add({ id: node.id, kind: 'steps', outs: 1, ins: 0, latency: 0, arrival: 0, pattern: checkSteps(node.pattern), source: node });
    else if (node.kind === 'midi') {
      new MidiControl(node.filter); // checks the filter
      add({ id: node.id, kind: 'midi', outs: 4, ins: 0, latency: 0, arrival: 0, filter: { ...node.filter }, source: node });
    }
    else fail(`node ${(node as RackNode).id}: unknown kind`);
  }
  const after = new Map<Draft, Set<Draft>>([...drafts.values()].map((d) => [d, new Set<Draft>()]));
  const ends = (from: string, to: string, what: string) => {
    const a = drafts.get(from) ?? fail(`${what}: no node ${from}`), b = drafts.get(to) ?? fail(`${what}: no node ${to}`);
    if (a.kind === 'output' || b.kind === 'input') fail(`${what} runs backwards`);
    after.get(a)!.add(b);
    return [a, b] as const;
  };
  const audio = doc.audio.map((c, k) => {
    const [a, b] = ends(c.from, c.to, `audio cable ${k} (${c.from} to ${c.to})`);
    if (a.kind === 'curve' || a.kind === 'steps' || a.kind === 'midi') fail(`audio cable ${k}: ${a.id} gives a control signal`);
    const port = c.port ?? 'in';
    if (b.ins === 0) fail(`audio cable ${k}: ${b.id} takes no audio`);
    if (port === 'key' && b.ins !== 4) fail(`audio cable ${k}: ${b.id} has no key input`);
    const first = c.channel ?? 0;
    if (!(Number.isInteger(first) && first >= 0 && first < a.outs)) fail(`audio cable ${k}: ${a.id} has no channel ${first}`);
    return { a, b, key: port === 'key', first };
  });
  const mods = (doc.mod ?? []).map((c, k) => {
    const [a, b] = ends(c.from, c.to, `modulation cable ${k} (${c.from} to ${c.to}.${c.param})`);
    if (!(Number.isFinite(c.amount) && Math.abs(c.amount) <= 1)) fail(`modulation cable ${k}: amount outside [-1, 1]`);
    const channel = c.channel ?? 0;
    if (!(Number.isInteger(channel) && channel >= 0 && channel < a.outs)) fail(`modulation cable ${k}: ${a.id} has no channel ${channel}`);
    let param = 0, range: ParamRange;
    if (c.map !== undefined && c.map !== 'signed' && c.map !== 'unsigned') fail(`modulation cable ${k}: map is signed or unsigned`);
    if (c.mode !== undefined && c.mode !== 'value' && c.mode !== 'event') fail(`modulation cable ${k}: mode is value or event`);
    if (c.mode === 'value' && c.map !== undefined) fail(`modulation cable ${k}: a value cable carries its value unmapped`);
    if (c.mode === 'event' && !b.spec) fail(`modulation cable ${k}: an event cable fires a processor's parameter`);
    if (b.kind === 'gain' || b.kind === 'width' || b.kind === 'pan') {
      if (c.param !== b.kind) fail(`modulation cable ${k}: a ${b.kind} node's parameter is ${b.kind}`);
      range = c.range ?? (b.kind === 'gain' ? GAIN_RANGE : b.kind === 'width' ? WIDTH_RANGE : PAN_RANGE);
    } else if (b.spec) {
      param = paramId(b.spec, c.param, 0);
      const p = b.spec.params[param]!;
      range = c.range ?? { min: p.min, max: p.max, scale: { kind: 'linear' } };
    } else return fail(`modulation cable ${k}: ${b.id} has no parameters`);
    // a mapped source as a scale and an offset: signed 2u - 1, unsigned (s + 1) / 2
    const scale = c.map === 'signed' ? 2 : c.map === 'unsigned' ? 0.5 : 1, offset = c.map === 'signed' ? -1 : c.map === 'unsigned' ? 0.5 : 0;
    return { a, b, channel, param, range, amount: c.amount, scale, offset, mode: c.mode };
  });
  const triggers = (doc.triggers ?? []).map((c, k) => {
    const [a, b] = ends(c.from, c.to, `trigger cable ${k} (${c.from} to ${c.to})`);
    if (b.kind !== 'curve' || b.sync === 'project') fail(`trigger cable ${k}: ${b.id} is not a free or one-shot curve`);
    const channel = c.channel ?? 0, threshold = c.threshold ?? 0.5, rearm = c.rearm ?? threshold / 2;
    if (!(Number.isInteger(channel) && channel >= 0 && channel < a.outs)) fail(`trigger cable ${k}: ${a.id} has no channel ${channel}`);
    if (!(Number.isFinite(threshold) && Number.isFinite(rearm) && rearm <= threshold)) fail(`trigger cable ${k}: a finite threshold and a rearm level at most the threshold`);
    return { a, b, channel, threshold, rearm };
  });
  // Kahn's order; what is left after it lies on a cycle
  const degree = new Map<Draft, number>([...drafts.values()].map((d) => [d, 0]));
  for (const targets of after.values()) for (const t of targets) degree.set(t, degree.get(t)! + 1);
  const order: Draft[] = [], ready = [...drafts.values()].filter((d) => degree.get(d) === 0);
  while (ready.length) {
    const d = ready.shift()!;
    order.push(d);
    for (const t of after.get(d)!) if (degree.set(t, degree.get(t)! - 1).get(t) === 0) ready.push(t);
  }
  if (order.length !== drafts.size) {
    // A node Kahn's order left over still has a left-over source (else it would have been ordered), so walking back
    // from one along cables between left-over nodes repeats a node: the walk between the repeats is a cycle. Named in
    // cable order from its first node in the document (plans/01 A3: show the offending route).
    const all = [...drafts.values()], stuck = all.filter((d) => !order.includes(d));
    const path: Draft[] = [];
    let at = stuck[0]!;
    while (!path.includes(at)) {
      path.push(at);
      const here = at;
      at = stuck.find((s) => after.get(s)!.has(here))!;
    }
    const loop = path.slice(path.indexOf(at)).reverse(), first = loop.reduce((k, d, i) => (all.indexOf(d) < all.indexOf(loop[k]!) ? i : k), 0);
    const cycle = [...loop.slice(first), ...loop.slice(0, first), loop[first]!].map((d) => d.id);
    fail(`a cycle without delay: ${cycle.join(' to ')}`);
  }
  for (const d of order) {
    let arrival = 0;
    for (const c of [...audio, ...mods, ...triggers]) if (c.b === d) arrival = Math.max(arrival, c.a.arrival + c.a.latency);
    d.arrival = compensate ? arrival : 0;
  }
  const index = new Map(order.map((d, i) => [d, i]));
  const delay = (a: Draft, b: Draft) => (compensate ? b.arrival - (a.arrival + a.latency) : 0);
  const nodes: PlanNode[] = [];
  for (const d of order) {
    const { spec, source, ...node } = d;
    if (spec && source?.kind === 'processor') {
      const sample = source.sample === undefined ? undefined : options.assets?.[source.sample] ?? fail(`node ${source.id}: no asset ${source.sample}`);
      const module = await load(spec), channels = spec.inputs === 0 ? spec.outputs! : spec.inputs ?? 2;
      const capacity = capacitySeconds(spec, source.capacity ?? (sample ? sampleCapacity(sample.channels[0]?.length ?? 0, sampleRate) : undefined));
      // loaded once here, so a sample the processor does not take, or one too long for it, is refused before any
      // engine plays (a replacement keeps the playing rack)
      if (sample) {
        try {
          new Engine(module, sampleRate, channels, capacity).loadSample(sample);
        } catch (e) {
          fail(`node ${source.id}: sample ${source.sample}: ${(e as Error).message}`);
        }
      }
      node.processor = {
        module, channels, sample,
        capacity,
        params: Object.entries(source.params ?? {}).map(([name, value]): [number, number] => [paramId(spec, name, value), value]),
        names: spec.params.map((p) => p.name), defaults: spec.params.map((p) => p.default), bypass: !!source.bypass,
        sync: Object.entries(source.sync ?? {}).map(([name, s]): [number, number, boolean] => [paramId(spec, name, 0), s.beats, s.unit === 'Hz']),
        telemetry: (spec.telemetry ?? []).map((t) => ({ ...t })),
      };
    }
    nodes.push(node);
  }
  return {
    sampleRate, maxBlockFrames: block, outputLatencyFrames: compensate ? drafts.get(RACK_OUTPUT)!.arrival : 0,
    tempo: [...(doc.tempo ?? [{ beat: 0, bpm: 120 }])], nodes,
    audio: audio.map(({ a, b, key, first }) => {
      // a mono output (or the last channel taken) feeds both channels; a mono input takes the average of left and right
      const stereo = a.outs - first >= 2, mono = b.ins === 1;
      const channels = mono ? (stereo ? [first, first + 1] : [first]) : stereo ? [first, first + 1] : [first, first];
      const into = mono ? channels.map(() => 0) : key ? [2, 3] : [0, 1];
      return { from: index.get(a)!, to: index.get(b)!, delay: delay(a, b), channels, into, gain: mono && stereo ? 0.5 : 1 };
    }),
    mod: mods.map((c) => ({ from: index.get(c.a)!, to: index.get(c.b)!, delay: delay(c.a, c.b), channels: [c.channel], into: [0], gain: c.amount * c.scale, param: c.param, range: c.range, ...(c.offset ? { offset: c.amount * c.offset } : {}), ...(c.mode ? { mode: c.mode } : {}) })),
    triggers: triggers.map((c) => ({ from: index.get(c.a)!, to: index.get(c.b)!, delay: delay(c.a, c.b), channels: [c.channel], into: [0], gain: 1, threshold: c.threshold, rearm: c.rearm })),
  };
}

/** A cable's delay line: each channel written at the source's frames, read `delay` frames later. */
class Delay {
  private readonly lines: Float32Array[];
  private readonly mask: number;
  private at = 0;
  constructor(channels: number, private readonly delay: number, block: number) {
    let size = 1;
    while (size < delay + block) size *= 2;
    this.lines = Array.from({ length: channels }, () => new Float32Array(size));
    this.mask = size - 1;
  }
  /** Writes `frames` of `source`'s `channels`, then adds (times `gain`) the delayed frames into `into`'s `to`. */
  pass(source: readonly Float32Array[], into: readonly Float32Array[], channels: readonly number[], to: readonly number[], frames: number, gain: number): void {
    const { mask, at, delay } = this;
    for (let k = 0; k < channels.length; k++) {
      const line = this.lines[k]!, src = source[channels[k]!]!, dst = into[to[k]!]!;
      for (let i = 0; i < frames; i++) line[(at + i) & mask] = src[i]!;
      for (let i = 0; i < frames; i++) dst[i]! += gain * line[(at + i - delay) & mask]!;
    }
  }
  advance(frames: number): void {
    this.at = (this.at + frames) & this.mask;
  }
}

interface Running {
  node: PlanNode;
  out: Float32Array[];
  audio: { cable: PlanCable; delay: Delay }[];
  /** Per parameter: its cables, their range, their sum this block, and the sum's last frame of the block before. */
  /** Per modulated parameter: its cables, their sum (value cables bring their source's turn, read through `scratch`),
   * the value cables' depth and whether it is an event parameter (modulation.ts ModOptions). */
  mods: Map<number, { cables: { cable: PlanCable; delay: Delay }[]; range: ParamRange; sum: Float32Array; tail: number; offset: number; depth: number; event: boolean; scratch: Float32Array }>;
  /** A curve node's trigger cables: each delayed into its buffer, and whether its signal is above its threshold. */
  trig: { cable: PlanCable; delay: Delay; buf: Float32Array; above: boolean }[];
  engine?: Engine;
  base: number;
  queue: { frame: number; value: number }[];
  /** A gain node's glide: from where, to where, and the frames done of `glide`. */
  from: number;
  target: number;
  done: number;
  /** The last value set per synced parameter. */
  synced: Float64Array;
  /** A curve node: the curve playing, the swaps queued by frame (fade in frames), and while one fades in, the curve
   * it replaces and the frames left. */
  baked?: BakedCurve;
  swaps: { frame: number; baked: BakedCurve; fade: number }[];
  fadeFrom: BakedCurve | null;
  fadeLeft: number;
  fadeTotal: number;
  /** A free or one-shot curve: its phase in cycles, whether a one-shot has been triggered, its triggers' frames. */
  phase: number;
  fired: boolean;
  triggers: number[];
  /** The largest |sample| of each output channel since the last read (the output node: the rack's output). */
  peaks: Float32Array;
  /** A midi node's state and its messages by frame (null: release every note). */
  midi?: MidiControl;
  messages: { frame: number; data: readonly number[] | null }[];
  bypass?: { dry: Delay; share: number; target: number; queue: { frame: number; on: boolean }[] };
}

/** What RackSlot may do to a PreparedRack that its public API does not offer (set in PreparedRack's static block). */
let rackInternals: {
  shell(plan: RackPlan, clock: MusicalClock): PreparedRack;
  build(rack: PreparedRack): boolean;
  start(rack: PreparedRack, frame: number): void;
  run(rack: PreparedRack, input: readonly Float32Array[], output: readonly Float32Array[], frames: number, spans: readonly Span[]): void;
};

export class PreparedRack {
  /** Frames from the rack's input (and its program clock) to its output. */
  readonly outputLatencyFrames: number;
  readonly maxBlockFrames: number;
  readonly sampleRate: number;
  readonly clock: MusicalClock;
  private position = 0;
  private readonly running: Running[];
  private readonly byId: Map<string, Running>;
  private readonly staging: Float32Array[];
  private readonly dry: Float32Array[];

  /** Processor nodes whose engine `build` has yet to instantiate. */
  private readonly unbuilt: Running[];

  /** A rack without engines (build adds them), on its own clock or on `clock`, shared with the rack it replaces. */
  private constructor(plan: RackPlan, clock?: MusicalClock) {
    const block = plan.maxBlockFrames;
    this.sampleRate = plan.sampleRate;
    this.maxBlockFrames = block;
    this.outputLatencyFrames = plan.outputLatencyFrames;
    this.clock = clock ?? new MusicalClock(plan.sampleRate, new TempoMap(plan.tempo));
    this.staging = Array.from({ length: 4 }, () => new Float32Array(block));
    this.dry = [new Float32Array(block), new Float32Array(block)];
    this.running = plan.nodes.map((node) => ({
      node, out: Array.from({ length: node.outs }, () => new Float32Array(block)), audio: [], mods: new Map(), base: node.gain ?? 1, queue: [], from: node.gain ?? 1, target: node.gain ?? 1, done: 0,
      synced: new Float64Array(node.processor?.sync.length ?? 0).fill(NaN),
      ...(node.kind === 'midi' ? { midi: new MidiControl(node.filter) } : {}), messages: [],
      peaks: new Float32Array(node.kind === 'output' ? 2 : node.outs), phase: 0, fired: false, triggers: [],
      ...(node.curve ? { baked: node.curve } : {}), swaps: [], fadeFrom: null, fadeLeft: 0, fadeTotal: 0, trig: [],
    }));
    this.byId = new Map(this.running.map((r) => [r.node.id, r]));
    for (const cable of plan.audio) this.running[cable.to]!.audio.push({ cable, delay: new Delay(cable.channels.length, cable.delay, block) });
    for (const cable of plan.mod) {
      const event = cable.mode === 'event', target = this.running[cable.to]!;
      const entry = target.mods.get(cable.param!) ?? { cables: [], range: cable.range!, sum: new Float32Array(block), tail: 0, offset: 0, depth: 0, event, scratch: new Float32Array(block) };
      if (entry.event !== event) fail(`node ${target.node.id}: modulation cables on one parameter are all event cables or none`);
      entry.offset += cable.offset ?? 0;
      if (cable.mode === 'value') entry.depth += cable.gain;
      if (JSON.stringify(entry.range) !== JSON.stringify(cable.range)) fail(`node ${target.node.id}: modulation cables on one parameter need one range`);
      entry.cables.push({ cable, delay: new Delay(1, cable.delay, block) });
      target.mods.set(cable.param!, entry);
    }
    for (const cable of plan.triggers ?? []) this.running[cable.to]!.trig.push({ cable, delay: new Delay(1, cable.delay, block), buf: new Float32Array(block), above: false });
    this.unbuilt = this.running.filter((r) => r.node.processor);
  }

  /** Instantiates the next processor's engine, if one is left; true when none is. Why one at a time: an engine takes
   * up to about 1 ms to instantiate (a sine or saw producer, Node 26 on an M5 Max), so a rack replacing another in an
   * AudioWorklet (RackSlot) is built one engine per quantum, never several in one 2.667 ms quantum. */
  private build(): boolean {
    const r = this.unbuilt.shift();
    if (r) {
      const p = r.node.processor!, engine = new Engine(p.module, this.sampleRate, p.channels, p.capacity);
      for (const [id, value] of p.params) engine.set(id, value);
      if (p.sample) engine.loadSample(p.sample);
      for (const [param, m] of r.mods) engine.modulate(param, m.range, p.defaults[param]!, { depth: m.depth, event: m.event });
      r.engine = engine;
      const on = p.bypass ? 1 : 0;
      r.bypass = { dry: new Delay(2, r.node.latency, this.maxBlockFrames), share: on, target: on, queue: [] };
    }
    return this.unbuilt.length === 0;
  }

  static {
    rackInternals = {
      shell: (plan, clock) => new PreparedRack(plan, clock),
      build: (rack) => rack.build(),
      start: (rack, frame) => {
        rack.position = frame;
      },
      run: (rack, input, output, frames, spans) => rack.run(input, output, frames, spans),
    };
  }

  /** A prepared rack from a compiled plan: engines instantiated, delay lines allocated. Synchronous, so an
   * AudioWorklet can call it on a plan posted to it. */
  static fromPlan(plan: RackPlan): PreparedRack {
    const rack = new PreparedRack(plan);
    while (!rack.build());
    return rack;
  }

  /** compileRack, then fromPlan. */
  static async prepare(doc: RackDoc, options: RackOptions): Promise<PreparedRack> {
    return PreparedRack.fromPlan(await compileRack(doc, options));
  }

  /** Queues events, all or none: false (nothing queued) when a node's queue lacks room for its share. */
  enqueue(events: readonly RackEvent[]): boolean {
    const share = new Map<Engine, number>(), baked = new Map<RackEvent, BakedCurve>();
    for (const e of events) {
      if (!Number.isFinite(e.frame)) fail(`event frame ${e.frame} is not finite`);
      if (e.kind !== 'base' && e.kind !== 'reset' && e.kind !== 'bypass' && e.kind !== 'midi' && e.kind !== 'trigger' && e.kind !== 'curve') continue;
      const r = this.byId.get(e.node) ?? fail(`event for no node ${e.node}`);
      if (e.kind === 'curve') {
        if (r.node.kind !== 'curve') fail(`event: curve for ${r.node.id}, which is not a curve node`);
        if (!(e.fade === undefined || (Number.isFinite(e.fade) && e.fade >= 0 && e.fade <= 1))) fail(`event: curve fade ${e.fade} outside 0 to 1 s`);
        baked.set(e, 'table' in e.curve ? e.curve : bakeCurve(e.curve, 1e-5));
        continue;
      }
      if (e.kind === 'trigger') {
        if (r.node.kind !== 'curve' || r.node.sync === 'project') fail(`event: trigger for ${r.node.id}: only a free or one-shot curve takes one`);
        continue;
      }
      if (e.kind === 'midi' || r.midi) {
        if (!r.midi || (e.kind !== 'midi' && e.kind !== 'reset')) fail(`event: ${e.kind} for ${r.node.id}: a midi node takes midi and reset, midi only a midi node`);
        if (e.kind === 'midi' && !(Array.isArray(e.data) && e.data.length >= 1 && e.data.every((b) => Number.isInteger(b) && b >= 0 && b <= 255))) fail(`event: midi for ${r.node.id} needs bytes 0 to 255`);
        continue;
      }
      if (e.kind === 'bypass') {
        if (!r.bypass || typeof e.on !== 'boolean') fail('event: bypass takes a processor and on: true or false');
        continue;
      }
      if (r.node.kind === 'gain') {
        if (e.kind === 'reset' || !(e.param === 'gain' && Number.isFinite(e.value) && Math.abs(e.value) <= 4)) fail(`event: gain node ${r.node.id} takes gain in [-4, 4]`);
        continue;
      }
      if (r.node.kind === 'width') {
        if (e.kind === 'reset' || !(e.param === 'width' && Number.isFinite(e.value) && e.value >= 0 && e.value <= 4)) fail(`event: width node ${r.node.id} takes width in [0, 4]`);
        continue;
      }
      if (r.node.kind === 'pan') {
        if (e.kind === 'reset' || !(e.param === 'pan' && Number.isFinite(e.value) && Math.abs(e.value) <= 1)) fail(`event: pan node ${r.node.id} takes pan in [-1, 1]`);
        continue;
      }
      const engine = r.engine ?? fail(`event: node ${r.node.id} has no parameters`);
      if (e.kind === 'base' && (!r.node.processor!.names.includes(e.param) || !Number.isFinite(e.value))) fail(`event: ${r.node.id} has no parameter ${e.param}, or its value is not finite`);
      if (e.kind === 'base' && r.node.processor!.sync.some(([id]) => r.node.processor!.names[id] === e.param)) fail(`event: ${r.node.id}.${e.param} follows the tempo`);
      share.set(engine, (share.get(engine) ?? 0) + 1);
    }
    for (const [engine, n] of share) if (engine.free < n) return false;
    for (const e of events) {
      if (e.kind !== 'base' && e.kind !== 'reset' && e.kind !== 'bypass' && e.kind !== 'midi' && e.kind !== 'trigger' && e.kind !== 'curve') {
        this.clock.schedule(e);
        continue;
      }
      const r = this.byId.get(e.node)!, frame = Math.max(this.position, Math.round(e.frame)) + r.node.arrival;
      const insert = <T extends { frame: number }>(queue: T[], item: T) => {
        let i = queue.length;
        while (i > 0 && queue[i - 1]!.frame > frame) i--;
        queue.splice(i, 0, item);
      };
      if (e.kind === 'curve') insert(r.swaps, { frame, baked: baked.get(e)!, fade: Math.round((e.fade ?? 0) * this.sampleRate) });
      else if (e.kind === 'trigger') {
        let i = r.triggers.length;
        while (i > 0 && r.triggers[i - 1]! > frame) i--;
        r.triggers.splice(i, 0, frame);
      } else if (e.kind === 'midi') insert(r.messages, { frame, data: [...e.data] });
      else if (r.midi) insert(r.messages, { frame, data: null });
      else if (e.kind === 'bypass') insert(r.bypass!.queue, { frame, on: e.on });
      else if (e.kind === 'base' && (r.node.kind === 'gain' || r.node.kind === 'width' || r.node.kind === 'pan')) insert(r.queue, { frame, value: e.value });
      else if (e.kind === 'base') r.engine!.schedule(frame, r.node.processor!.names.indexOf(e.param), e.value);
      else r.engine!.schedule(frame, RESET, 0);
    }
    return true;
  }

  /** Runs `frames` (1 to maxBlockFrames) frames: `input` (two channels) in, the rack's output into `output`. */
  processInto(input: readonly Float32Array[], output: readonly Float32Array[], frames: number): void {
    if (!(Number.isInteger(frames) && frames >= 1 && frames <= this.maxBlockFrames)) fail(`frames ${frames} outside 1 to ${this.maxBlockFrames}`);
    this.run(input, output, frames, this.clock.advance(frames));
  }

  /** processInto on the clock's spans for these frames, advanced by the caller (RackSlot runs two racks on one). */
  private run(input: readonly Float32Array[], output: readonly Float32Array[], frames: number, spans: readonly Span[]): void {
    const staging = this.staging;
    for (const r of this.running) {
      const { node } = r;
      if (node.kind === 'input') {
        for (let c = 0; c < 2; c++) {
          if (input[c]) r.out[c]!.set(input[c]!.subarray(0, frames));
          else r.out[c]!.fill(0, 0, frames);
        }
        continue;
      }
      for (const x of staging) x.fill(0, 0, frames);
      for (const { cable, delay } of r.audio) delay.pass(this.running[cable.from]!.out, staging, cable.channels, cable.into, frames, cable.gain);
      for (const m of r.mods.values()) {
        m.sum.fill(0, 0, frames);
        for (const { cable, delay } of m.cables) {
          if (cable.mode !== 'value') { delay.pass(this.running[cable.from]!.out, [m.sum], cable.channels, cable.into, frames, cable.gain); continue; }
          // a value cable brings its source's turn of the knob
          m.scratch.fill(0, 0, frames);
          delay.pass(this.running[cable.from]!.out, [m.scratch], cable.channels, cable.into, frames, 1);
          for (let i = 0; i < frames; i++) m.sum[i] = m.sum[i]! + cable.gain * toTurn(m.range, m.scratch[i]!);
        }
        if (m.offset) for (let i = 0; i < frames; i++) m.sum[i] = m.sum[i]! + m.offset;
      }
      for (const t of r.trig) {
        // a rise to the threshold from below the rearm level restarts the curve on that frame
        t.buf.fill(0, 0, frames);
        t.delay.pass(this.running[t.cable.from]!.out, [t.buf], t.cable.channels, t.cable.into, frames, 1);
        const threshold = t.cable.threshold!, rearm = t.cable.rearm!;
        let added = false;
        for (let i = 0; i < frames; i++) {
          const v = t.buf[i]!;
          if (!t.above && v >= threshold) {
            t.above = true;
            r.triggers.push(this.position + i);
            added = true;
          } else if (t.above && v < rearm) t.above = false;
        }
        if (added) r.triggers.sort((a, b) => a - b);
      }
      if (node.kind === 'output') for (let c = 0; c < 2; c++) output[c]!.set(staging[c]!.subarray(0, frames));
      else if (node.kind === 'processor') {
        this.runEngine(r, frames, spans);
        this.mixBypass(r, frames);
      } else if (node.kind === 'gain' || node.kind === 'width' || node.kind === 'pan') this.runGain(r, frames);
      else if (node.kind === 'curve') this.runCurve(r, spans, frames); else if (node.kind === 'steps') stepSignal(node.pattern!, spans, r.out[0]!, this.position);
      else if (r.midi) this.runMidi(r, frames);
    }
    for (const r of this.running) {
      const outs = r.node.kind === 'output' ? output : r.out;
      for (let c = 0; c < r.peaks.length; c++) {
        const x = outs[c]!;
        let peak = r.peaks[c]!;
        for (let i = 0; i < frames; i++) peak = Math.max(peak, Math.abs(x[i]!));
        r.peaks[c] = peak;
      }
      for (const { delay } of r.audio) delay.advance(frames);
      for (const m of r.mods.values()) for (const { delay } of m.cables) delay.advance(frames);
      for (const { delay } of r.trig) delay.advance(frames);
      r.bypass?.dry.advance(frames);
    }
    this.position += frames;
  }

  /** Telemetry (plans/01-existing-processors-20261210-bfd26955.md A3): the largest |sample| of each output channel of
   * every node since the last call, by node id; the rack's own output under `output`, its input under `input`. Each
   * call starts the next reading at 0. A NaN sample does not count. */
  meters(): Record<string, number[]> {
    const out: Record<string, number[]> = {};
    for (const r of this.running) {
      out[r.node.id] = Array.from(r.peaks);
      r.peaks.fill(0);
    }
    return out;
  }

  /** Telemetry (plans/01-existing-processors-20261210-bfd26955.md A3): each processor's own readings since the last
   * call (ProcessorSpec.telemetry: a limiter's or a gate's gain reduction), by node id and reading name; nodes without
   * readings are left out, and a bypassed processor, which still runs, still reports. Each call starts the readings
   * again from 0. Why readings from the cores rather than from the
   * audio: a reduction estimated from output over input also counts the input gain and the delay, and cannot see a
   * detector's decision; the core reports the gain it applied. */
  telemetry(): Record<string, Record<string, number>> {
    const out: Record<string, Record<string, number>> = {};
    for (const r of this.running) {
      const specs = telemetryOf(r.node);
      if (!specs.length || !r.engine) continue;
      out[r.node.id] = Object.fromEntries(specs.map((t, k) => [t.name, r.engine!.telemetry[k]!]));
      r.engine.clearTelemetry();
    }
    return out;
  }

  /** As telemetry, into `into`: each node's readings in plan order (telemetryOf), the larger of what `into` holds and
   * the reading, or their sum for a count (TelemetrySpec fold sum). */
  drainTelemetry(into: Float32Array): void {
    let k = 0;
    for (const r of this.running) {
      const specs = telemetryOf(r.node), n = specs.length;
      if (!n) continue;
      // a count adds up across drains; a reading keeps its largest
      for (let t = 0; t < n; t++, k++) into[k] = specs[t]!.fold === 'sum' ? into[k]! + r.engine!.telemetry[t]! : Math.max(into[k]!, r.engine!.telemetry[t]!);
      r.engine!.clearTelemetry();
    }
  }

  /** As meters, into `into`: each node's channels in plan order, the larger of what `into` holds and the reading. */
  drainPeaks(into: Float32Array): void {
    let k = 0;
    for (const r of this.running) {
      for (const p of r.peaks) {
        into[k] = Math.max(into[k]!, p);
        k++;
      }
      r.peaks.fill(0);
    }
  }

  /** A processor's frames. A cabled or tempo-synced parameter steps once per window of MOD_STEP frames counted from
   * the rack's frame 0: a cable gives the window its sum at the frame before the window, the tempo its value at the
   * window's first frame. Why windows on the rack's frames, valued from before the window: both are known when the
   * window starts, whatever block it starts in, so any block split renders the same samples. */
  private runEngine(r: Running, frames: number, spans: readonly Span[]): void {
    const engine = r.engine!, sync = r.node.processor!.sync, stepped = r.mods.size > 0 || sync.length > 0, ins = engine.inputs.length;
    for (let at = 0, n = 0; at < frames; at += n) {
      const frame = this.position + at, into = frame % MOD_STEP;
      n = Math.min(stepped ? MOD_STEP - into : engine.block, frames - at, engine.block);
      if (stepped && into === 0) for (const [param, m] of r.mods) engine.modulation(param, at > 0 ? m.sum[at - 1]! : m.tail);
      if (sync.length && into === 0) {
        const span = spans.find((s) => frame < s.frame + s.frames) ?? spans[spans.length - 1]!;
        const bpm = span.tempo.bpmAt(this.clock.beatAt(span, frame));
        sync.forEach(([id, beats, hz], k) => {
          const value = hz ? bpm / (60 * beats) : (60 * beats) / bpm;
          if (value !== r.synced[k]) engine.set(id, (r.synced[k] = value));
        });
      }
      for (let c = 0; c < ins; c++) engine.inputs[c]!.set(this.staging[c]!.subarray(at, at + n));
      engine.process(n);
      for (let c = 0; c < r.node.outs; c++) r.out[c]!.set(engine.outputs[c]!.subarray(0, n), at);
    }
    for (const m of r.mods.values()) m.tail = m.sum[frames - 1]!;
  }

  /** Crossfades a processor's output with its input delayed by its latency, so bypass keeps the timeline, along a 5 ms
   * smoothstep: on tests/click.ts's measure a linear crossfade from a 440 Hz shift of a 220 Hz tone to the tone scored
   * 3.49, over the limit of 3. */
  private mixBypass(r: Running, frames: number): void {
    const b = r.bypass!, dry = this.dry, step = 1 / (BYPASS_FADE * this.sampleRate);
    for (const x of dry) x.fill(0, 0, frames);
    if (r.node.ins > 0) b.dry.pass(this.staging, dry, r.node.ins === 1 ? [0, 0] : [0, 1], [0, 1], frames, 1);
    if (b.share === 0 && b.target === 0 && !b.queue.length) return;
    for (let i = 0; i < frames; i++) {
      while (b.queue.length && b.queue[0]!.frame <= this.position + i) b.target = b.queue.shift()!.on ? 1 : 0;
      if (b.share !== b.target) b.share = b.target > b.share ? Math.min(b.target, b.share + step) : Math.max(b.target, b.share - step);
      // b.share moves linearly; the mix follows its smoothstep, whose ends have no corner (see runGain)
      const share = b.share * b.share * (3 - 2 * b.share);
      for (let c = 0; c < r.node.outs; c++) r.out[c]![i] = b.share === 1 ? dry[c]![i]! : (1 - share) * r.out[c]![i]! + share * dry[c]![i]!;
    }
  }

  /** A curve node, frame by frame: a swapped-in curve takes over on its frame (under a fade, the old curve's value
   * shares the output linearly), a trigger restarts a free or one-shot phase, and the phase gives the value: in project
   * mode from the playhead, as curveSignal computes it, otherwise from the node's own phase, which advances by the
   * current curve's rate (a rate in beats at each frame's tempo); a one-shot holds its end value from phase 1 on. */
  private runCurve(r: Running, spans: readonly Span[], frames: number): void {
    const oneshot = r.node.sync === 'oneshot';
    let span = 0;
    for (let i = 0; i < frames; i++) {
      const frame = this.position + i;
      while (r.swaps.length && r.swaps[0]!.frame <= frame) {
        const s = r.swaps.shift()!;
        r.fadeFrom = s.fade > 0 ? r.baked! : null;
        r.fadeLeft = r.fadeTotal = s.fade;
        r.baked = s.baked;
      }
      while (r.triggers.length && r.triggers[0]! <= frame) {
        r.triggers.shift();
        r.phase = 0;
        r.fired = true;
      }
      while (frame >= spans[span]!.frame + spans[span]!.frames) span++;
      const s = spans[span]!;
      let left = this.curveValue(r, r.baked!, s, frame, false), right = this.curveValue(r, r.baked!, s, frame, true);
      if (r.fadeFrom) {
        const share = (r.fadeTotal - r.fadeLeft + 1) / (r.fadeTotal + 1);
        left = share * left + (1 - share) * this.curveValue(r, r.fadeFrom, s, frame, false);
        right = share * right + (1 - share) * this.curveValue(r, r.fadeFrom, s, frame, true);
        if (--r.fadeLeft === 0) r.fadeFrom = null;
      }
      r.out[0]![i] = left;
      r.out[1]![i] = right;
      if (r.node.sync === 'project') continue;
      const { rate } = r.baked!.curve;
      r.phase += 'hz' in rate ? rate.hz / this.sampleRate : s.tempo.bpmAt(this.clock.beatAt(s, frame)) / (60 * rate.beats * this.sampleRate);
      if (!oneshot) r.phase -= Math.floor(r.phase);
    }
  }

  /** Curve `b`'s value at `frame` for this node's sync mode; `right` adds the stereo phase (not in one-shot mode). */
  private curveValue(r: Running, b: BakedCurve, s: Span, frame: number, right: boolean): number {
    const c = b.curve, shift = (c.phase ?? 0) + (right ? c.stereoPhase ?? 0 : 0);
    if (r.node.sync === 'project') {
      const seconds = s.playing ? s.seconds + (frame - s.anchor) / s.sampleRate : s.tempo.secondsAt(s.from);
      const cycles = 'beats' in c.rate ? (s.playing ? s.tempo.beatAt(seconds) : s.from) / c.rate.beats : seconds * c.rate.hz;
      return lookupCurve(b, cycles + shift);
    }
    if (r.node.sync === 'oneshot') return !r.fired ? lookupCurve(b, 0) : r.phase >= 1 ? b.table[b.table.length - 1]! : lookupCurve(b, r.phase);
    return lookupCurve(b, r.phase + shift);
  }

  /** A midi node: its messages applied on their frames, its four values held between them. */
  private runMidi(r: Running, frames: number): void {
    const midi = r.midi!, values = midi.values, end = this.position + frames;
    let at = 0;
    while (at < frames) {
      while (r.messages.length && r.messages[0]!.frame <= this.position + at) {
        const m = r.messages.shift()!;
        if (m.data) midi.message(m.data);
        else midi.release();
      }
      const next = Math.min(frames, (r.messages[0]?.frame ?? end) - this.position);
      for (let c = 0; c < 4; c++) r.out[c]!.fill(values[c]!, at, next);
      at = next;
    }
  }

  /** A gain or width node (a width node's value is its width, the output M + w S and M - w S): a base event starts a smoothstep glide (3u^2 - 2u^3) from the gain it finds, its first step on the
   * event's frame and its last exactly on the target; cables add their modulation in the gain's range on top. Why a
   * smoothstep rather than a linear ramp: on tests/click.ts's measure a linear 5 ms ramp's corners score 4.2, over the
   * limit of 3, a smoothstep 1.1 (a step 966). */
  private runGain(r: Running, frames: number): void {
    const [left, right] = this.staging, m = r.mods.get(0), glide = r.node.glide ?? 0, width = r.node.kind === 'width', pan = r.node.kind === 'pan';
    for (let i = 0; i < frames; i++) {
      while (r.queue.length && r.queue[0]!.frame <= this.position + i) {
        [r.from, r.target, r.done] = [r.base, r.queue.shift()!.value, 0];
        if (glide === 0) r.base = r.target;
      }
      if (glide > 0 && r.base !== r.target) {
        const u = ++r.done / glide;
        r.base = u >= 1 ? r.target : r.from + (r.target - r.from) * u * u * (3 - 2 * u);
      }
      const g = m ? modulated(m.range, r.base, m.sum[i]!, m.depth) : r.base;
      if (pan) {
        // the far side along a quarter sine; the centre copies the input
        const far = g === 0 ? 1 : Math.abs(g) >= 1 ? 0 : Math.cos((Math.abs(g) * Math.PI) / 2);
        r.out[0]![i] = g > 0 ? left![i]! * far : left![i]!;
        r.out[1]![i] = g < 0 ? right![i]! * far : right![i]!;
      } else if (!width) {
        r.out[0]![i] = left![i]! * g;
        r.out[1]![i] = right![i]! * g;
      } else if (g === 1) {
        // neutral: the input itself, where M + S would round
        r.out[0]![i] = left![i]!;
        r.out[1]![i] = right![i]!;
      } else {
        const mid = (left![i]! + right![i]!) * 0.5, side = (left![i]! - right![i]!) * 0.5 * g;
        r.out[0]![i] = mid + side;
        r.out[1]![i] = mid - side;
      }
    }
  }
}

/** How RackSlot.replace swaps a rack in. */
export interface ReplaceOptions {
  /** The revision the replacement replaces: it must be the slot's (RackSlot.revision), or the replacement is refused. */
  revision: number;
  /** Program frame to swap on (default: as soon as the new rack is built). A frame before that, or before an earlier
   * replacement's swap and fade end, swaps on that frame instead; the reply says which. */
  frame?: number;
  /** Crossfade seconds, 0 to 1 (default 0.02): the old rack's output gives way to the new one's along a smoothstep. */
  fade?: number;
  /** Events for the new rack, taken all or none with it; a frame before the swap lands on the swap. */
  events?: readonly RackEvent[];
  /** A tempo map that takes effect on the swap frame, as a tempo command there would (default: the tempo stays). */
  tempo?: readonly TempoSegment[] | null;
}

/** A replacement's reply: the swap's revision and frame, or a refusal with the slot's revision and, if the replacement
 * itself was wrong rather than late, why. */
export type ReplaceResult = { ok: true; revision: number; frame: number } | { ok: false; revision: number; error?: string };

/** A replacement's default fade. On tests/click.ts's measure, swapping a 220 Hz tone for its 440 Hz shift (a rack
 * started fresh, so its phase is its own) scored 3.91 with a 5 ms smoothstep, over the limit of 3, 2.38 with 10 ms and
 * 1.56 with 20 ms. */
const REPLACE_FADE = 0.02;

/** A playing rack that another can replace while sound continues (plans/01-existing-processors-20261210-bfd26955.md
 * A3, compare-and-swap): `replace` takes a compiled plan for the slot's revision, builds it one engine per block, then
 * swaps it in on a frame with a smoothstep crossfade, the old rack and the new one running together on the fade's
 * frames. The clock carries on (transport, position, loop, tempo), and every rack of a slot runs on it.
 * The new rack starts from silence: its engines, delays and curves begin fresh on the swap frame, and the old rack's
 * tails and queued events end with its fade.
 * Why build in steps rather than all at once: the 12-node rack of scripts/rack-bench.mjs takes 4.6 ms (median) to build
 * under Node 26, nearly two 2.667 ms quanta, so an AudioWorklet building it in one go would miss a deadline; one engine
 * takes up to about 1 ms. Why a revision check: an edit made against a rack that another edit replaced would undo that
 * edit; it is refused, and its author rebuilds it on the current document.
 * VERIFIED: tests/rack-slot.test.ts; in Chromium, e2e/consumer/page.mjs. */
export class RackSlot {
  /** The revision of the newest rack scheduled: 0 for the first, one more per accepted replacement. */
  revision = 0;
  /** The revision of the rack playing now. */
  playing = 0;
  private current: PreparedRack;
  private readonly clock: MusicalClock;
  private readonly scratch: Float32Array[];
  /** The rack giving way, and the fade's frames done and in all. */
  private fading: { rack: PreparedRack; done: number; total: number } | null = null;
  /** Built racks waiting for their frame, in swap order. */
  private readonly waiting: { rack: PreparedRack; frame: number; fade: number; revision: number }[] = [];
  private preparing: { rack: PreparedRack; frame?: number; fade: number; events: readonly RackEvent[]; tempo: TempoMap | null; reply: (r: ReplaceResult) => void } | null = null;

  constructor(rack: PreparedRack) {
    this.current = rack;
    this.clock = rack.clock;
    this.scratch = [new Float32Array(rack.maxBlockFrames), new Float32Array(rack.maxBlockFrames)];
  }

  /** The next program frame the slot plays. */
  get position(): number {
    return this.clock.position;
  }

  /** The newest rack scheduled: the one `enqueue` addresses. */
  get rack(): PreparedRack {
    return this.waiting[this.waiting.length - 1]?.rack ?? this.current;
  }

  /** Queues events for the newest rack scheduled (PreparedRack.enqueue). */
  enqueue(events: readonly RackEvent[]): boolean {
    return this.rack.enqueue(events);
  }

  /** Starts replacing the rack: `reply` is called once, at once on a refusal (a revision other than the slot's, a
   * replacement already being built, a plan for another sample rate or block size), otherwise from processInto when
   * the new rack is built and its events are queued, or refused. */
  replace(plan: RackPlan, options: ReplaceOptions, reply: (result: ReplaceResult) => void): void {
    const refuse = (error?: string) => reply({ ok: false, revision: this.revision, ...(error === undefined ? {} : { error }) });
    if (options.revision !== this.revision || this.preparing) return refuse();
    const { sampleRate, maxBlockFrames } = this.current;
    if (plan.sampleRate !== sampleRate || plan.maxBlockFrames !== maxBlockFrames) return refuse(`rack: a replacement needs sample rate ${sampleRate} and blocks of ${maxBlockFrames} frames`);
    const fade = options.fade ?? REPLACE_FADE;
    if (!(Number.isFinite(fade) && fade >= 0 && fade <= 1)) return refuse(`rack: replacement fade ${fade} outside 0 to 1 s`);
    if (options.frame !== undefined && !Number.isFinite(options.frame)) return refuse(`rack: replacement frame ${options.frame} is not finite`);
    try {
      const tempo = options.tempo ? new TempoMap(options.tempo) : null;
      this.preparing = { rack: rackInternals.shell(plan, this.clock), ...(options.frame === undefined ? {} : { frame: options.frame }), fade: Math.round(fade * sampleRate), events: options.events ?? [], tempo, reply };
    } catch (e) {
      refuse(e instanceof Error ? e.message : String(e));
    }
  }

  /** PreparedRack.processInto for the rack playing, swapping and crossfading on the frames due, then one step of a
   * replacement's build. */
  processInto(input: readonly Float32Array[], output: readonly Float32Array[], frames: number): void {
    if (!(Number.isInteger(frames) && frames >= 1 && frames <= this.current.maxBlockFrames)) fail(`frames ${frames} outside 1 to ${this.current.maxBlockFrames}`);
    for (let at = 0; at < frames; ) {
      const position = this.clock.position;
      while (this.waiting.length && this.waiting[0]!.frame <= position) {
        const next = this.waiting.shift()!;
        this.fading = next.fade > 0 ? { rack: this.current, done: 0, total: next.fade } : null;
        this.current = next.rack;
        this.playing = next.revision;
      }
      const fading = this.fading;
      const n = Math.min(frames - at, (this.waiting[0]?.frame ?? Infinity) - position, fading ? fading.total - fading.done : Infinity);
      const ins = at ? input.map((x) => x.subarray(at)) : input, outs = at ? output.map((x) => x.subarray(at)) : output;
      const spans = this.clock.advance(n);
      rackInternals.run(this.current, ins, outs, n, spans);
      if (fading) {
        rackInternals.run(fading.rack, ins, this.scratch, n, spans);
        for (let i = 0; i < n; i++) {
          const u = (fading.done + i + 1) / fading.total, share = u * u * (3 - 2 * u);
          for (let c = 0; c < 2; c++) outs[c]![i] = (1 - share) * this.scratch[c]![i]! + share * outs[c]![i]!;
        }
        fading.done += n;
        if (fading.done === fading.total) this.fading = null;
      }
      at += n;
    }
    this.prepareStep();
  }

  /** PreparedRack.meters of the rack playing. */
  meters(): Record<string, number[]> {
    return this.current.meters();
  }

  /** PreparedRack.drainPeaks of the rack playing. */
  drainPeaks(into: Float32Array): void {
    this.current.drainPeaks(into);
  }

  /** PreparedRack.telemetry of the rack playing. */
  telemetry(): Record<string, Record<string, number>> {
    return this.current.telemetry();
  }

  /** PreparedRack.drainTelemetry of the rack playing. */
  drainTelemetry(into: Float32Array): void {
    this.current.drainTelemetry(into);
  }

  /** One engine of the replacement being built; when it is complete, its frame is fixed and its events queued. */
  private prepareStep(): void {
    const p = this.preparing;
    if (!p || !rackInternals.build(p.rack)) return;
    this.preparing = null;
    const now = this.clock.position, last = this.waiting[this.waiting.length - 1];
    const free = last ? last.frame + last.fade : this.fading ? now + this.fading.total - this.fading.done : now;
    const frame = Math.max(now, free, p.frame === undefined ? now : Math.round(p.frame));
    rackInternals.start(p.rack, frame);
    try {
      if (!p.rack.enqueue(p.events)) return p.reply({ ok: false, revision: this.revision, error: 'rack: too many events for one node queue' });
    } catch (e) {
      return p.reply({ ok: false, revision: this.revision, error: e instanceof Error ? e.message : String(e) });
    }
    if (p.tempo) this.clock.schedule({ frame, kind: 'tempo', tempo: p.tempo });
    this.waiting.push({ rack: p.rack, frame, fade: p.fade, revision: ++this.revision });
    p.reply({ ok: true, revision: this.revision, frame });
  }
}

export interface RenderRackOptions extends RackOptions {
  /** The rack's input, two channels of equal length (default silence of `frames`). */
  input?: readonly Float32Array[];
  /** Frames to render without an input. */
  frames?: number;
  /** Seconds rendered after the input ends. */
  tail?: number;
  events?: readonly RackEvent[];
}

/** Renders a rack offline: the input plus `tail`, with the rack's latency flushed at the end and trimmed from the
 * start, so the output lines up with the input. */
export async function renderRack(doc: RackDoc, options: RenderRackOptions): Promise<Float32Array[]> {
  const rack = await PreparedRack.prepare(doc, options);
  const input = options.input ?? [];
  const length = input[0]?.length ?? options.frames ?? 0;
  if (input.length && (input.length !== 2 || input[1]!.length !== length)) fail('input needs two channels of equal length');
  const latency = rack.outputLatencyFrames, total = length + Math.round(Math.max(0, options.tail ?? 0) * options.sampleRate);
  if (options.events && !rack.enqueue(options.events)) fail('too many events for one node queue');
  const out = [new Float32Array(total + latency), new Float32Array(total + latency)];
  const block = rack.maxBlockFrames, inBlock = [new Float32Array(block), new Float32Array(block)], outBlock = [new Float32Array(block), new Float32Array(block)];
  for (let at = 0; at < total + latency; at += block) {
    const n = Math.min(block, total + latency - at);
    for (let c = 0; c < 2; c++) {
      inBlock[c]!.fill(0);
      if (input[c] && at < length) inBlock[c]!.set(input[c]!.subarray(at, Math.min(length, at + n)));
    }
    rack.processInto(inBlock, outBlock, n);
    for (let c = 0; c < 2; c++) out[c]!.set(outBlock[c]!.subarray(0, n), at);
  }
  return out.map((x) => x.slice(latency));
}
