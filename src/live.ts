/** Main-thread side of live mode: rings, control and worklet nodes. The DSP runs in the AudioWorklet rather than in a
 * Worker per processor, because a Worker costs a thread, its memory and a ring hop each way for work that takes
 * microseconds per quantum. */

import type { Recording } from './engine.ts';
import type { ModOptions, ParamRange } from './modulation.ts';
import { capacitySeconds, load } from './offline.ts';
import {
  DSP, GRAPH_INPUT, GRAPH_OUTPUT, RACK, RACK_COURIER, RACK_PLAYING, type DspOptions, type GraphInputOptions, type GraphOutputOptions, type ModulateMessage,
  type RackCourierOptions, type RackMessage, type RackProcessorOptions, type RackReply, type SampleMessage, type SampleReply,
} from './protocol.ts';
import { audioRings, CLOSED, Control, controlRing, FIRST_FRAME, statusBuffer } from './rings.ts';
import { bakeCurve } from './curve.ts';
import { compileRack, meterChannels, telemetryOf, type RackDoc, type RackEvent, type RackOptions, type RackPlan, type ReplaceOptions, type ReplaceResult } from './rack.ts';
import { paramId, type ProcessorSpec } from './spec.ts';

const installed = new WeakMap<BaseAudioContext, Promise<void>>();
/** The next rack key (RackProcessorOptions.key). */
let racks = 0;

/** Loads the package's worklet module into `context` once. Live use needs a cross-origin-isolated page
 * (SharedArrayBuffer). */
export function install(context: BaseAudioContext): Promise<void> {
  let done = installed.get(context);
  if (!done) {
    if (typeof SharedArrayBuffer === 'undefined' || globalThis.crossOriginIsolated === false)
      return Promise.reject(new Error('live processing needs a cross-origin-isolated page (COOP + COEP headers)'));
    done = context.audioWorklet.addModule(new URL('./worklet.js', import.meta.url));
    installed.set(context, done);
    done.catch(() => installed.delete(context));
  }
  return done;
}

export interface LiveOptions {
  /** Channels for processors without fixed I/O (default 2). */
  channels?: number;
  params?: Readonly<Record<string, number>>;
  capacity?: number;
  /** Rings to consume, one per input channel; new rings when omitted. */
  input?: SharedArrayBuffer[];
  /** Rings to produce into, one per output channel; new rings when omitted. */
  output?: SharedArrayBuffer[];
  /** Capacity in frames of rings created here (default 8192). */
  frames?: number;
  /** The recording a processor plays (sample_source); the worklet copies it in before the first quantum, on the audio
   * thread. HYPOTHESIS: that takes about 1 ms per second of stereo (10.9 ms for 10 s in Node); not measured in a
   * browser. */
  sample?: Recording;
}

export interface Live {
  /** The worklet node. Its audio moves only through the rings; its one graph input stays unconnected. */
  node: AudioWorkletNode;
  /** Input rings: write audio here (from any thread, one producer per ring). */
  input: SharedArrayBuffer[];
  /** Output rings: read processed audio here (one consumer per ring). */
  output: SharedArrayBuffer[];
  control: Control;
  /** Replaces the recording a running processor plays (sample_source). The worklet loads it between two quanta and
   * resolves with the frame from which it plays: the output up to that frame came from the previous recording, from it
   * on from this one, as from an Engine that loads it after that many frames. The frame depends on when the message
   * reaches the audio thread, so it cannot be chosen; set parameters for it with `control.set` once it is known.
   * Rejects with a RangeError a recording beyond the capacity fixed at creation, and any recording for a processor
   * that plays none; the previous recording keeps playing. The channels are copied here and their buffers transferred,
   * so the audio thread copies them only into the module, where it builds the band-limited copies (the same work and
   * time as `sample` at creation). Calls are answered in order. */
  loadSample(sample: Recording): Promise<number>;
  /** Lets a control signal move parameter `name`: from the next quantum the parameter follows its set value (`control.set`
   * moves it) plus the newest value of `ring`, a one-channel ring (`audioRings(1)`, filled by `graphInput` or another
   * processor), as a part of its knob's turn in `range` (default: linear over the parameter's range). The ring is read
   * at most 64 frames apart and never waited for: while it is empty the last value holds, a backlog beyond 256 frames
   * is dropped. A null ring ends the modulation and leaves the parameter at the value set by then. A `control.set` on a
   * modulated parameter moves its set value on the record's frame, as it would without the cable.
   * HYPOTHESIS: 64-frame steps (1.3 ms at 48 kHz) do not click, since the modules smooth their parameters
   * (c/lib/smooth.h); e2e checks a filter's output against modulation, not its clicks.
   * `options` (modulation.ts ModOptions): the value cables' depth, or that the parameter is an event its ring fires. */
  modulate(name: string, ring: SharedArrayBuffer | null, range?: ParamRange, options?: ModOptions): void;
  /** The context frame of the render quantum in which the processor computed its frame 0; null before. A processor
   * without inputs computes one quantum per callback, so its frame k is computed at context frame first + k while its
   * output rings have room: the frame a change due at a context time lands on (midi/voice.ts voiceFrame). */
  readonly first: number | null;
  /** Stops the processor for good: its node leaves the graph and the audio thread stops running it from the next
   * quantum (its process() returns false). A processor otherwise runs until its context closes. Idempotent. */
  close(): void;
}

/** Starts a processor on the audio thread, consuming its input rings and filling its output rings. */
export async function live(spec: ProcessorSpec, context: BaseAudioContext, options: LiveOptions = {}): Promise<Live> {
  const channels = options.channels ?? 2;
  const inputs = spec.inputs ?? channels;
  const outputs = spec.outputs ?? channels;
  const input = options.input ?? (inputs ? audioRings(inputs, options.frames) : []);
  const output = options.output ?? audioRings(outputs, options.frames);
  if (input.length !== inputs || output.length !== outputs)
    throw new RangeError(`${spec.name}: needs ${inputs} input and ${outputs} output ring(s)`);
  const params = Object.entries(options.params ?? {}).map(([n, v]): [number, number] => [paramId(spec, n, v), v]);
  const [module] = await Promise.all([load(spec), install(context)]);
  const control = controlRing();
  const status = statusBuffer();
  const processorOptions: DspOptions = {
    module, channels, capacity: capacitySeconds(spec, options.capacity), params, input, output, control, status,
    sample: options.sample,
  };
  // VERIFIED: in make e2e, Chromium 151 rejects a node with neither inputs nor outputs; with one unconnected input and
  // no output it still runs every render quantum.
  const node = new AudioWorkletNode(context, DSP, { numberOfInputs: 1, numberOfOutputs: 0, processorOptions });
  // The worklet answers every SampleMessage in order, so replies pair with the oldest waiting call.
  const waiting: { resolve: (frame: number) => void; reject: (error: Error) => void }[] = [];
  node.port.onmessage = ({ data }: MessageEvent<SampleReply>) => {
    const call = waiting.shift();
    if (data.error === undefined) call?.resolve(data.frame);
    else call?.reject(new RangeError(`${spec.name}: ${data.error}`));
  };
  const loadSample = (sample: Recording) => new Promise<number>((resolve, reject) => {
    const channels = sample.channels.map((c) => c.slice());
    const message: SampleMessage = { sample: { sampleRate: sample.sampleRate, channels } };
    node.port.postMessage(message, channels.map((c) => c.buffer)); // a throw here rejects before anything waits
    waiting.push({ resolve, reject });
  });
  const controls = new Control(spec, control, status, options.params);
  const modulate = (name: string, ring: SharedArrayBuffer | null, range?: ParamRange, how?: ModOptions) => {
    const id = paramId(spec, name, 0), p = spec.params.find((q) => q.name === name)!;
    // The creation value, not controls.value(name): that may be a set still due, which must land on its own frame.
    const base = options.params?.[name] ?? p.default;
    const message: ModulateMessage = { modulate: { id, ring, base, range: range ?? { min: p.min, max: p.max, scale: { kind: 'linear' } }, ...(how ? { options: how } : {}) } };
    node.port.postMessage(message);
  };
  const counters = new Float64Array(status);
  return {
    node, input, output, control: controls, loadSample, modulate, close: closer(node, status),
    get first() { return counters[FIRST_FRAME]! > 0 ? counters[FIRST_FRAME]! - 1 : null; },
  };
}

export interface Bridge {
  node: AudioWorkletNode;
  rings: SharedArrayBuffer[];
  /** Frames moved so far. */
  readonly frames: number;
  /** Graph input: frames dropped because the rings were full. Graph output: frames of silence played for lack of data. */
  readonly lost: number;
  /** Graph input: the context frame of its first frame (frame k of the rings, without drops, played at first + k);
   * null before the first one. */
  readonly first: number | null;
  /** Stops the bridge for good, as Live.close does. */
  close(): void;
}

/** Sets a node's closed flag, which its process() reads every quantum, and takes it out of the graph. */
const closer = (node: AudioWorkletNode, status: SharedArrayBuffer) => () => {
  new Float64Array(status)[CLOSED] = 1;
  node.disconnect();
};

function bridge(node: AudioWorkletNode, rings: SharedArrayBuffer[], status: SharedArrayBuffer): Bridge {
  const counters = new Float64Array(status);
  return {
    node,
    rings,
    close: closer(node, status),
    get frames() { return counters[0]!; },
    get lost() { return counters[1]!; },
    get first() { return counters[FIRST_FRAME]! > 0 ? counters[FIRST_FRAME]! - 1 : null; },
  };
}

/** A node that copies whatever the graph connects to it into rings (one per channel); connect sources to `node`. */
export async function graphInput(
  context: BaseAudioContext,
  options: { channels?: number; rings?: SharedArrayBuffer[]; frames?: number } = {},
): Promise<Bridge> {
  await install(context);
  const rings = options.rings ?? audioRings(options.channels ?? 2, options.frames);
  const status = statusBuffer();
  const processorOptions: GraphInputOptions = { rings, status };
  const node = new AudioWorkletNode(context, GRAPH_INPUT, {
    numberOfInputs: 1, numberOfOutputs: 0, channelCount: rings.length, channelCountMode: 'explicit', processorOptions,
  });
  return bridge(node, rings, status);
}

/** A node that plays rings (one per channel) into the graph; connect `node` to a destination. It starts once
 * `prefill` frames are queued (default 256, two render quanta) and rebuffers to that level after an underrun. */
export async function graphOutput(
  context: BaseAudioContext,
  options: { rings: SharedArrayBuffer[]; prefill?: number },
): Promise<Bridge> {
  await install(context);
  const status = statusBuffer();
  const processorOptions: GraphOutputOptions = { rings: options.rings, prefill: options.prefill ?? 256, status };
  const node = new AudioWorkletNode(context, GRAPH_OUTPUT, {
    numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [options.rings.length], processorOptions,
  });
  return bridge(node, options.rings, status);
}

/** A rack playing in one AudioWorklet node: connect sources to `node` (stereo) and `node` to a destination. */
export interface LiveRack {
  node: AudioWorkletNode;
  /** Frames from the node's input to its output: the playing rack's compensated latency. */
  readonly latency: number;
  /** Frames the rack has played: the program clock that event frames refer to. */
  readonly position: number;
  /** The revision of the newest rack scheduled (RackSlot.revision): 0 for the one liveRack made, one more per
   * replacement accepted. */
  readonly revision: number;
  /** The revision playing, as of the last quantum. */
  readonly playing: number;
  /** Queues events for the newest rack scheduled, all or none; resolves false when a node's queue lacks room, rejects
   * on an invalid event. */
  enqueue(events: readonly RackEvent[]): Promise<boolean>;
  /** Replaces the rack while it plays (plans/01 A3, src/rack.ts RackSlot): compiles `doc` on this thread, then the
   * worklet builds it one engine per quantum and swaps it in on `frame` (default: once built) with a `fade` crossfade
   * (default 20 ms), the clock going on; a `doc.tempo` takes effect on the swap frame. Resolves with the swap's
   * revision and frame, or `{ ok: false, revision }` when `revision` (default: this.revision at the call) is no longer
   * the rack's or another replacement is being built. Rejects, the old rack playing on, when `doc` does not compile or
   * the new rack refuses `events`, or after close. `processors` and `compensate` default to liveRack's. */
  replace(doc: RackDoc, options?: Partial<Omit<ReplaceOptions, 'tempo'>> & Partial<Pick<RackOptions, 'processors' | 'compensate'>>): Promise<ReplaceResult>;
  /** The largest |sample| of each output channel of every node of the playing rack since the last call
   * (PreparedRack.meters), read from memory the worklet raises every quantum; this call zeroes it. A quantum's peak
   * written between the read and the zeroing is lost, which a view's meter does not notice. */
  meters(): Record<string, number[]>;
  /** Each processor's own readings since the last call (PreparedRack.telemetry: a limiter's or a gate's gain
   * reduction), by node id and reading name, the largest over the quanta since; this call zeroes them. */
  telemetry(): Record<string, Record<string, number>>;
  /** Stops the node for good, as Live.close. */
  close(): void;
}

/** `events` with every curve edit's curve baked here, off the audio thread (bakeCurve allocates). */
const baked = (events: readonly RackEvent[]): RackEvent[] =>
  events.map((e) => (e.kind === 'curve' && !('table' in e.curve) ? { ...e, curve: bakeCurve(e.curve, 1e-5) } : e));

/** Compiles `doc` on this thread (src/rack.ts compileRack) and plays it in one AudioWorklet node of `context`, the
 * same rack renderRack renders offline. `events` are queued before the first quantum, so they land on their frames
 * even in an OfflineAudioContext. Why one node for the whole rack rather than a node per module: the modules then run
 * in one order on one clock, sample-aligned with the offline render, without a ring hop between them. */
export async function liveRack(context: BaseAudioContext, doc: RackDoc, options: Omit<RackOptions, 'sampleRate' | 'maxBlockFrames'> & { events?: readonly RackEvent[] }): Promise<LiveRack> {
  const compile = (d: RackDoc, o: Partial<Pick<RackOptions, 'processors' | 'compensate'>> = {}) => {
    const compensate = o.compensate ?? options.compensate;
    return compileRack(d, { processors: o.processors ?? options.processors, ...(compensate === undefined ? {} : { compensate }), ...(options.assets ? { assets: options.assets } : {}), sampleRate: context.sampleRate, maxBlockFrames: 128 });
  };
  const [plan] = await Promise.all([compile(doc), install(context)]);
  /** A revision's latency and meter and telemetry memory, laid out by node (meterChannels, telemetryOf). */
  const entry = (p: RackPlan) => {
    const layout = p.nodes.map((n) => [n.id, meterChannels(n)] as const), meters = new SharedArrayBuffer(4 * layout.reduce((s, [, n]) => s + n, 0));
    const readings = p.nodes.filter((n) => telemetryOf(n).length).map((n) => [n.id, telemetryOf(n).map((t) => t.name)] as const);
    const telemetry = new SharedArrayBuffer(4 * readings.reduce((s, [, names]) => s + names.length, 0));
    return { latency: p.outputLatencyFrames, layout, peaks: new Float32Array(meters), meters, readings, values: new Float32Array(telemetry), telemetry };
  };
  /** The entries of the revisions scheduled. */
  const revisions = new Map([[0, entry(plan)]]);
  const key = racks++, status = statusBuffer(), processorOptions: RackProcessorOptions = { key, plan, events: baked(options.events ?? []), status, meters: revisions.get(0)!.meters, telemetry: revisions.get(0)!.telemetry };
  const node = new AudioWorkletNode(context, RACK, {
    numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'discrete', processorOptions,
  });
  const waiting = new Map<number, (reply: RackReply) => void>();
  let next = 0, revision = 0;
  node.port.onmessage = ({ data }: MessageEvent<RackReply>) => {
    const call = waiting.get(data.id);
    waiting.delete(data.id);
    call?.(data);
  };
  const ask = (answer: (reply: RackReply) => void) => {
    const id = next++;
    waiting.set(id, answer);
    return id;
  };
  const counters = new Float64Array(status);
  /** The playing revision's entry, or while the reply that announces it is on its way (a swap on the next quantum
   * can come first) the newest before it; entries of older revisions are dropped. */
  const playing = () => {
    let now = counters[RACK_PLAYING]!;
    while (!revisions.has(now)) now--;
    for (const k of revisions.keys()) if (k < now) revisions.delete(k);
    return revisions.get(now)!;
  };
  return {
    node, close: closer(node, status),
    get latency() { return playing().latency; },
    get position() { return counters[0]!; },
    get revision() { return revision; },
    get playing() { return counters[RACK_PLAYING]!; },
    meters: () => {
      const { layout, peaks } = playing(), out: Record<string, number[]> = {};
      let k = 0;
      for (const [id, n] of layout) {
        out[id] = Array.from(peaks.subarray(k, k + n));
        k += n;
      }
      peaks.fill(0);
      return out;
    },
    telemetry: () => {
      const { readings, values } = playing(), out: Record<string, Record<string, number>> = {};
      let k = 0;
      for (const [id, names] of readings) out[id] = Object.fromEntries(names.map((name) => [name, values[k++]!]));
      values.fill(0);
      return out;
    },
    enqueue: (events) => new Promise((resolve, reject) => {
      const message: RackMessage = { id: ask((r) => (r.error === undefined ? resolve(r.ok) : reject(new RangeError(r.error)))), events: baked(events) };
      node.port.postMessage(message);
    }),
    replace: async (replacement, o = {}) => {
      if (counters[CLOSED]) throw new RangeError('rack: closed');
      const expected = o.revision ?? revision, p = await compile(replacement, o);
      const replace: ReplaceOptions = { revision: expected, ...(o.frame === undefined ? {} : { frame: o.frame }), ...(o.fade === undefined ? {} : { fade: o.fade }), events: baked(o.events ?? []), tempo: replacement.tempo ? [...replacement.tempo] : null };
      const e = entry(p);
      return new Promise<ReplaceResult>((resolve, reject) => {
        const id = ask((r) => {
          if (r.error !== undefined) return reject(new RangeError(r.error));
          if (!r.ok) return resolve({ ok: false, revision: r.revision! });
          revisions.set(r.revision!, e);
          revision = Math.max(revision, r.revision!);
          resolve({ ok: true, revision: r.revision!, frame: r.frame! });
        });
        // the plan's WebAssembly.Modules travel in processorOptions (RackCourierOptions); the courier ends at once
        const processorOptions: RackCourierOptions = { rack: key, id, plan: p, options: replace, meters: e.meters, telemetry: e.telemetry };
        new AudioWorkletNode(context, RACK_COURIER, { numberOfInputs: 0, numberOfOutputs: 1, processorOptions });
      });
    },
  };
}
