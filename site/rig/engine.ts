/** The hero rig's audio (plans/2026-12-08_21-49_hero-rig-workflow.md P2): one session (site/audio.ts, so Panic, the
 * master meter and PEAK SHARE follow it) that plays the rig document. Each module node is a chain like a card's: a
 * summing input, a graphInput bridge, the module live in the AudioWorklet, and routeLive's on/off crossfade with the
 * loudness match, played into the node's own output instead of the master. Cables are gains that fade in and out, so
 * a cable plugged or pulled while the rig plays does not click. The engine applies the operations site/rig/model.ts
 * computes from each edit, one batch after another.
 * Why every node through the audio graph rather than chaining the modules' rings directly: a cable can then join any
 * output to any input and sum there, and three graph hops measured 10.7 ms in Chromium (P0), under the 30 ms bound.
 * VERIFIED: e2e/docs.ts plays the default rig on a recording, mutes it, switches the reverb off, and adds and deletes
 * a module while it plays. */
import { audioRings, graphInput, graphOutput, type Bridge } from 'defuss-audio-processors';
import { rmsDb } from '../card.ts';
import { spectrum } from 'defuss-audio-processors/ui/draw';
import { begin, end, graph, meter, playing, recording, RATE, type Graph, type RecordingName, type Session } from '../audio.ts';
import { processorAt } from '../demos.ts';
import { routeLive, type LiveRoute } from '../routing.ts';
import { chainDelay, INPUT, MIX_PORTS, OUTPUT, type RigDoc, type RigEdge, type RigNode, type RigOp } from './model.ts';

/** What the engine needs of a module node's view (site/rig/views.ts): its root, where the on/off switch and the screens
 * are, and the values its controls show. */
export interface NodeView {
  el: HTMLElement;
  params(): Record<string, number>;
  capacity(): number | undefined;
}

/** defuss-shadcn's tacho runtime. */
const tacho = () => (globalThis as { df$?: { shadcn?: { tacho?: { value(el: Element, v: number): void } } } }).df$?.shadcn?.tacho;

/** Time constant of a cable's fade in seconds (99% after 69 ms), the card's on/off fade. */
const FADE = 0.015;

interface Chain {
  /** Where cables end, by port id. */
  inputs: Record<string, AudioNode>;
  /** Where cables start. */
  output: AudioNode;
  /** Seconds the node delays its input; 0 for the input and output nodes, null before the first reading. */
  delay(): number | null;
  tick(): void;
  set(name: string, value: number): void;
  data(node: RigNode): Promise<void>;
  stop(): void;
}

const stereoBus = (ctx: BaseAudioContext, channels = 2) => new GainNode(ctx, { channelCount: channels, channelCountMode: 'explicit', channelInterpretation: 'speakers' });

/** The input node's source: a device (the default one, or by id) or one of the site's recordings, looped. */
async function openSource(g: Graph, source: string): Promise<{ node: AudioNode; stop(): void }> {
  if (source.startsWith('rec:')) return playing(g, (await recording(source.slice(4) as RecordingName)).channels, true, RATE, false);
  const deviceId = source.startsWith('device:') ? { exact: source.slice(7) } : undefined;
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId, echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
  return { node: new MediaStreamAudioSourceNode(g.context, { mediaStream: stream }), stop: () => stream.getTracks().forEach((t) => t.stop()) };
}

async function inputChain(g: Graph, node: RigNode): Promise<Chain> {
  // A mono microphone plays on both channels: the speakers interpretation copies a mono input to left and right.
  const output = stereoBus(g.context);
  let source = await openSource(g, String(node.data.source ?? 'default'));
  source.node.connect(output);
  let current = String(node.data.source ?? 'default');
  return {
    inputs: {}, output, delay: () => 0, tick: () => undefined, set: () => undefined,
    async data(n) {
      const next = String(n.data.source ?? 'default');
      if (next === current) return;
      current = next;
      // fade out, swap, fade in: the swap is no step in the signal
      output.gain.setTargetAtTime(0, g.context.currentTime, FADE);
      const opened = await openSource(g, next);
      source.node.disconnect();
      source.stop();
      source = opened;
      source.node.connect(output);
      output.gain.setTargetAtTime(1, g.context.currentTime + 6 * FADE, FADE);
    },
    stop: () => { source.stop(); source.node.disconnect(); },
  };
}

function outputChain(g: Graph, node: RigNode): Chain {
  const input = stereoBus(g.context), mute = new GainNode(g.context, { gain: node.data.muted ? 0 : 1 });
  input.connect(mute).connect(g.master);
  return {
    inputs: { in: input }, output: mute, delay: () => 0, tick: () => undefined, set: () => undefined,
    async data(n) { mute.gain.setTargetAtTime(n.data.muted ? 0 : 1, g.context.currentTime, FADE); },
    stop: () => mute.disconnect(),
  };
}

/** A module node: its inputs summed into the module's rings, its output through routeLive into the node's output. */
async function moduleChain(g: Graph, node: RigNode, view: NodeView): Promise<Chain> {
  const ctx = g.context, processor = await processorAt(node.type), { spec } = processor;
  const channels = spec.inputs ?? 2, keyed = node.ports.some((p) => p.id === 'key'), mix = node.ports.some((p) => p.id === 'in1');
  const inputs: Record<string, AudioNode> = {};
  let dry: AudioNode, into: AudioNode;
  if (keyed || mix) {
    // the main input and the key, or the mixer's slots, each a stereo pair of the module's input channels
    const pairs = keyed ? ['in', 'key'] : Array.from({ length: MIX_PORTS }, (_, k) => `in${k + 1}`);
    const merge = new ChannelMergerNode(ctx, { numberOfInputs: channels });
    pairs.forEach((id, k) => {
      const bus = inputs[id] = stereoBus(ctx), split = new ChannelSplitterNode(ctx, { numberOfOutputs: 2 });
      bus.connect(split);
      split.connect(merge, 0, 2 * k);
      split.connect(merge, 1, 2 * k + 1);
    });
    into = merge;
    dry = inputs[keyed ? 'in' : 'in1']!;
  } else {
    // a mono module (plate) hears the downmix
    into = dry = inputs.in = stereoBus(ctx, Math.min(2, channels));
  }
  // The rings first, the bridge into them last, once the module and its route run (see routeLive: a bridge started
  // before them would queue frames for good).
  const rings = audioRings(channels, 16384);
  const live = await processor.live(ctx, { channels: 2, params: view.params(), capacity: view.capacity(), input: rings, frames: 16384 });
  meter(g, live);
  const output = stereoBus(ctx);
  let bridge: Bridge | null = null;
  const from = { get frames() { return bridge?.frames ?? 0; } };
  // A level-change tacho (gate, limiter, multiband compressor) reads the module's own output before the switches, as
  // its card's does: with the match on, what is heard has the input's loudness by design.
  const change = view.el.querySelector('[data-tacho="change"]');
  let wet: SharedArrayBuffer[] | AudioNode = live.output, held: (() => number) | undefined, level: (() => void) | null = null;
  if (change && !mix) {
    const out = await graphOutput(ctx, { rings: live.output }), moduleTap = new AnalyserNode(ctx, { fftSize: 2048 }), inTap = new AnalyserNode(ctx, { fftSize: 2048 });
    const a = new Float32Array(2048), b = new Float32Array(2048);
    out.node.connect(moduleTap);
    dry.connect(inTap);
    wet = out.node;
    held = () => from.frames - out.frames;
    level = () => {
      if (!change.isConnected) return;
      moduleTap.getFloatTimeDomainData(a);
      inTap.getFloatTimeDomainData(b);
      const inDb = rmsDb(b, b.length, b.length);
      if (inDb > -70) tacho()?.value(change, Math.max(-24, Math.min(12, rmsDb(a, a.length, a.length) - inDb)));
    };
  }
  // the dry path is the input the module hears; the mixer has none to switch to (and no on/off)
  let route: LiveRoute;
  try {
    route = await routeLive(g, view.el, held ? { dry, wet, held } : { dry: mix ? null : dry, wet, from }, output);
    bridge = await graphInput(ctx, { rings });
  } catch (e) { live.close(); throw e; }
  into.connect(bridge.node);
  // the window's out screen: what the node plays
  const tap = new AnalyserNode(ctx, { fftSize: 4096, smoothingTimeConstant: 0.6 }), canvas = view.el.querySelector<HTMLCanvasElement>('.dap-screen:not([data-before]) canvas');
  output.connect(tap);
  g.views.push(() => { if (canvas?.isConnected) spectrum(canvas, tap); });
  return {
    inputs, output, delay: () => route.delay(), tick: () => { route.tick(); level?.(); },
    set: (name, value) => void live.control.set(name, value),
    async data() { /* a module's settings live in its view */ },
    stop: () => {
      route.stop();
      live.close();
      bridge?.close();
      output.disconnect();
      for (const n of Object.values(inputs)) n.disconnect();
    },
  };
}

export class RigEngine {
  private readonly chains = new Map<string, Chain>();
  private readonly cables = new Map<string, { gain: GainNode; from: AudioNode }>();
  private queue: Promise<void> = Promise.resolve();
  private stopped = false;
  private doc: RigDoc;

  private constructor(readonly g: Graph, doc: RigDoc, private readonly view: (id: string) => Promise<NodeView>) {
    this.doc = doc;
  }

  /** Starts the rig as the page's session (ending any card's) and builds `doc`. */
  static async start(doc: RigDoc, view: (id: string) => Promise<NodeView>): Promise<RigEngine> {
    const g = await graph(), engine = new RigEngine(g, doc, view);
    const session: Session = {
      card: 'rig', mode: 'live', graph: g,
      tick: () => { for (const c of engine.chains.values()) c.tick(); },
      delay: () => chainDelay(engine.doc, (id) => engine.chains.get(id)?.delay() ?? null),
      stop: () => engine.teardown(),
    };
    begin(session);
    try {
      await engine.apply(doc, [...doc.nodes.map((node): RigOp => ({ op: 'add', node })), ...doc.edges.map((edge): RigOp => ({ op: 'connect', edge }))]);
    } catch (e) {
      end(session);
      throw e;
    }
    return engine;
  }

  /** Applies `ops` (from model.diff) after the batches before them; `doc` is the document they lead to. */
  apply(doc: RigDoc, ops: readonly RigOp[]): Promise<void> {
    this.doc = doc;
    const run = this.queue.then(async () => {
      for (const o of ops) {
        if (this.stopped) return;
        if (o.op === 'disconnect') this.unplug(o.edge.id);
        else if (o.op === 'remove') { this.chains.get(o.node.id)?.stop(); this.chains.delete(o.node.id); }
        else if (o.op === 'add') await this.add(o.node);
        else if (o.op === 'connect') this.plug(o.edge);
        else await this.chains.get(o.node.id)?.data(o.node);
      }
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Each node's delay in seconds (null before its first reading), for the page's e2e. */
  delays(): Record<string, number | null> {
    return Object.fromEntries([...this.chains].map(([id, c]) => [id, c.delay()]));
  }

  /** A parameter of a module node changed in its view. */
  set(id: string, name: string, value: number): void {
    this.chains.get(id)?.set(name, value);
  }

  get playing(): boolean {
    return !this.stopped;
  }

  private async add(node: RigNode): Promise<void> {
    const chain = node.type === INPUT ? await inputChain(this.g, node) : node.type === OUTPUT ? outputChain(this.g, node) : await moduleChain(this.g, node, await this.view(node.id));
    if (this.stopped) return chain.stop();
    this.chains.set(node.id, chain);
  }

  private plug(edge: RigEdge): void {
    const from = this.chains.get(edge.source.node)?.output, to = this.chains.get(edge.target.node)?.inputs[edge.target.port];
    if (!from || !to || this.cables.has(edge.id)) return;
    const gain = new GainNode(this.g.context, { gain: 0 });
    from.connect(gain).connect(to);
    gain.gain.setTargetAtTime(1, this.g.context.currentTime, FADE);
    this.cables.set(edge.id, { gain, from });
  }

  private unplug(id: string): void {
    const cable = this.cables.get(id);
    if (!cable) return;
    this.cables.delete(id);
    cable.gain.gain.setTargetAtTime(0, this.g.context.currentTime, FADE);
    // gone after the fade (8 time constants: below -69 dB); a node removed meanwhile has already cut its output loose
    setTimeout(() => {
      try { cable.from.disconnect(cable.gain); } catch { /* not connected any more */ }
      cable.gain.disconnect();
    }, 8 * FADE * 1000);
  }

  private teardown(): void {
    this.stopped = true;
    for (const c of this.chains.values()) { try { c.stop(); } catch { /* the context closes next */ } }
    this.chains.clear();
    this.cables.clear();
  }
}

