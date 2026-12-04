/** Main-thread side of live mode: rings, control and worklet nodes. The DSP runs in the AudioWorklet rather than in a
 * Worker per processor, because a Worker costs a thread, its memory and a ring hop each way for work that takes
 * microseconds per quantum. */

import type { Recording } from './engine.ts';
import { capacitySeconds, load } from './offline.ts';
import { DSP, GRAPH_INPUT, GRAPH_OUTPUT, type DspOptions, type GraphInputOptions, type GraphOutputOptions } from './protocol.ts';
import { audioRings, Control, controlRing, statusBuffer } from './rings.ts';
import { paramId, type ProcessorSpec } from './spec.ts';

const installed = new WeakMap<BaseAudioContext, Promise<void>>();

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
  return { node, input, output, control: new Control(spec, control, status, options.params) };
}

export interface Bridge {
  node: AudioWorkletNode;
  rings: SharedArrayBuffer[];
  /** Frames moved so far. */
  readonly frames: number;
  /** Graph input: frames dropped because the rings were full. Graph output: frames of silence played for lack of data. */
  readonly lost: number;
}

function bridge(node: AudioWorkletNode, rings: SharedArrayBuffer[], status: SharedArrayBuffer): Bridge {
  const counters = new Float64Array(status);
  return {
    node,
    rings,
    get frames() { return counters[0]!; },
    get lost() { return counters[1]!; },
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
