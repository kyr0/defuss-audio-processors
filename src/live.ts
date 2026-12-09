/** Main-thread side of live mode: rings, control and worklet nodes. The DSP runs in the AudioWorklet rather than in a
 * Worker per processor, because a Worker costs a thread, its memory and a ring hop each way for work that takes
 * microseconds per quantum. */

import type { Recording } from './engine.ts';
import { capacitySeconds, load } from './offline.ts';
import {
  DSP, GRAPH_INPUT, GRAPH_OUTPUT, type DspOptions, type GraphInputOptions, type GraphOutputOptions, type SampleMessage,
  type SampleReply,
} from './protocol.ts';
import { audioRings, CLOSED, Control, controlRing, statusBuffer } from './rings.ts';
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
  /** Replaces the recording a running processor plays (sample_source). The worklet loads it between two quanta and
   * resolves with the frame from which it plays: the output up to that frame came from the previous recording, from it
   * on from this one, as from an Engine that loads it after that many frames. The frame depends on when the message
   * reaches the audio thread, so it cannot be chosen; set parameters for it with `control.set` once it is known.
   * Rejects with a RangeError a recording beyond the capacity fixed at creation, and any recording for a processor
   * that plays none; the previous recording keeps playing. The channels are copied here and their buffers transferred,
   * so the audio thread copies them only into the module, where it builds the band-limited copies (the same work and
   * time as `sample` at creation). Calls are answered in order. */
  loadSample(sample: Recording): Promise<number>;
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
  return { node, input, output, control: new Control(spec, control, status, options.params), loadSample, close: closer(node, status) };
}

export interface Bridge {
  node: AudioWorkletNode;
  rings: SharedArrayBuffer[];
  /** Frames moved so far. */
  readonly frames: number;
  /** Graph input: frames dropped because the rings were full. Graph output: frames of silence played for lack of data. */
  readonly lost: number;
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
