/** A patch's audio (plans/2026-12-09_02-10_patch-components-param-cables.md, moved from site/rig on 2026-12-09 so an
 * app such as a DAW can play patches): the engine builds a patch document (model.ts) in an AudioContext and applies
 * the operations model.diff computes from each edit, one batch after another. Each module node is a chain like a
 * docs card's: a summing input, a graphInput bridge, the module live in the AudioWorklet, and the on/off crossfade with
 * the loudness match (route.ts), played into the node's own output. Audio cables are gains that fade in and out, so a
 * cable plugged or pulled while the patch plays does not click. A parameter cable is a gain per target, set to the
 * target's amount, from the modulator's control output into the target's parameter input: a sum per parameter, bridged
 * into a ring that the module reads as the parameter's modulation (Live.modulate). A value source's cable (VALUE_SOURCES)
 * passes the target's value input first (ValueInput), and a cable into an event parameter fires it (config.ts
 * cableEvent, modulation.ts ModOptions).
 * Why every node through the audio graph rather than chaining the modules' rings directly: a cable can then join any
 * output to any input and sum there, and three graph hops measured 10.7 ms in Chromium (P0 of
 * plans/2026-12-08_21-49_hero-rig-workflow.md), under its 30 ms bound.
 * VERIFIED: e2e/docs.ts plays the hero's patch on a recording, mutes it, switches a module off, adds and deletes a
 * module while it plays, and cables an LFO to a parameter. */
import { audioRings, RingReader } from '../../rings.ts';
import type { ToolHost, ToolRun } from '../analysis/live.ts';
import { graphInput, graphOutput, type Bridge, type Live } from '../../live.ts';
import { MidiTransformer } from '../../midi/transform.ts';
import { MidiVoice, VOICES } from '../../midi/voice.ts';
import { modulated, toTurn, type ParamRange } from '../../modulation.ts';
import { announcePlay, announceStop, RESET_EVENT } from '../bind.ts';
import type { Recording } from '../../engine.ts';
import type { Processor } from '../../processor.ts';
import { takesMidi } from '../../instrument.ts';
import type { ControlSpec } from '../../spec.ts';
import type { MidiMonitor } from '../midi-monitor.ts';
import { series, spectrum } from '../draw.ts';
import { paramRange } from '../knob.tsx';
import { liveMidiMap, liveVoice, type MidiListener, NO_MIDI, openMidiInput, openMidiOutput } from './midi.ts';
import type { MidiMedium } from '../recorders/midi.ts';
import type { Recorder, RecorderIo } from '../recorders/recorder.ts';
import { cableEvent } from '../config.ts';
import { cableType, chainDelay, INPUT, isParamCable, MIDI, MIDI_INPUT, MIDI_OUTPUT, MIX_PORTS, OUTPUT, VALUE_SOURCES, type PatchDoc, type PatchEdge, type PatchNode, type PatchOp } from './model.ts';
import { routeLive, type LiveRoute } from './route.ts';
import { arpOut } from './arp-out.ts';

/** What the engine needs of a module node's view (windows.tsx): its root, where the on/off switch and the screens
 * are, and the values its controls show. */
export interface NodeView {
  el: HTMLElement;
  params(): Record<string, number>;
  capacity(): number | undefined;
  /** Events the module hears at start after its parameters, in order (bind.ts sequenceOf). */
  sequence?(): readonly { param: string; value: number }[];
  /** A meter's newest readings on its figures (its view file's `reading`). */
  reading?(values: readonly number[]): void;
  /** A tool's live analysis (its view file's `live`). */
  live?(host: ToolHost): Promise<ToolRun>;
  /** A recorder's controller (its view file's `recorder`). */
  recorder?: Recorder;
  /** The MIDI transformer's monitor (its view file's `monitor`). */
  monitor?: MidiMonitor;
  /** The controls of a module that runs on the main thread (a recorder, the MIDI transformer). */
  spec?: ControlSpec;
}

/** What the engine asks of the app that plays the patch. */
export interface PatchHost {
  context: BaseAudioContext;
  /** Where the output node plays. */
  destination: AudioNode;
  /** The module at an export path ("effects/reverb"). */
  processor(path: string): Promise<Processor>;
  /** Node `id`'s view: its controls, switches and screens. */
  view(id: string): Promise<NodeView>;
  /** The input node's source by its value: a device (devices.ts openInput) or one of the app's own (a recording). */
  source(value: string): Promise<{ node: AudioNode; stop(): void }>;
  /** Each module as it starts (the docs site meters its load). */
  started?(live: Live): void;
  /** A MIDI input node's source by its value: the app's own (a demo), else a device (midi.ts) is opened. */
  midiSource?(value: string, listener: MidiListener): Promise<{ stop(): void }> | null;
  /** The recording a node of `module` plays (an app's own): a sample source's sample, the LM-1's collection; without it,
   * the node plays silence. */
  sample?(module: string): Promise<Recording>;
}

/** A ring around a knob: a cable's source and how far it moves the knob, as defuss-shadcn's knob draws it. */
interface KnobRing { id: string; label: string; amount: number }
interface Shadcn {
  tacho?: { value(el: Element, v: number): void };
  knob?: { rings(el: Element, list: KnobRing[]): unknown; modulate(el: Element, values: Record<string, number | null> | null): number };
}
/** defuss-shadcn's runtime: the tachos, and the knobs' rings of the cables that move them. */
const shadcn = () => (globalThis as { df$?: { shadcn?: Shadcn } }).df$?.shadcn;
const tacho = () => shadcn()?.tacho;
/** A control signal's history on its window's screen: every 64th sample of the last 2 s at 48 kHz. */
const STRIDE = 64, HISTORY = 1500;

/** Time constant of a cable's fade in seconds (99% after 69 ms), the on/off switch's fade. */
const FADE = 0.015;
/** Frames of a parameter's modulation ring. */
const MOD_FRAMES = 4096;

interface Chain {
  /** Where audio cables end, by port id. */
  inputs: Record<string, AudioNode>;
  /** Where audio cables start. */
  output?: AudioNode;
  /** Where parameter cables start: a modulator's control signal, one channel. */
  control?: AudioNode;
  /** A control signal's newest value (a modulator's output), for the rings of the knobs it moves. */
  value?(): number;
  /** The knob of parameter `param` in the node's view. */
  knob?(param: string): HTMLElement | null;
  /** Where parameter cables to `param` end, made on first use; `release` drops one use. */
  param?(name: string): Promise<AudioNode>;
  release?(name: string): void;
  /** A value cable's way into parameter `name` (VALUE_SOURCES): null for an event parameter or a module without. */
  valueInput?(name: string): ValueInput | null;
  /** Where MIDI cables end: a message arriving at input `port`. */
  receive?(port: string, data: Uint8Array, time: number): void;
  /** Where MIDI cables start: the listeners of the node's MIDI output. */
  send?: Set<MidiListener>;
  /** A MIDI cable plugged into the node (+1) or pulled (-1). */
  plugMidi?(delta: number): void;
  /** A MIDI cable leaving the node's MIDI output (+1) or pulled (-1). */
  plugSend?(delta: number): void;
  /** Seconds the node delays its input; 0 for the input and output nodes, null before the first reading. */
  delay(): number | null;
  tick(): void;
  set(name: string, value: number): void;
  data(node: PatchNode): Promise<void>;
  stop(): void;
}

const bus = (ctx: BaseAudioContext, channels = 2) => new GainNode(ctx, { channelCount: channels, channelCountMode: 'explicit', channelInterpretation: 'speakers' });
const rmsDb = (x: Float32Array) => { let s = 0; for (const v of x) s += v * v; return 10 * Math.log10(s / x.length + 1e-30); };

async function inputChain(host: PatchHost, node: PatchNode): Promise<Chain> {
  const ctx = host.context;
  // A mono microphone plays on both channels: the speakers interpretation copies a mono input to left and right.
  const output = bus(ctx);
  let current = String(node.data.source ?? 'default');
  let source = await host.source(current);
  source.node.connect(output);
  return {
    inputs: {}, output, delay: () => 0, tick: () => undefined, set: () => undefined,
    async data(n) {
      const next = String(n.data.source ?? 'default');
      if (next === current) return;
      current = next;
      // fade out, swap, fade in: the swap is no step in the signal
      output.gain.setTargetAtTime(0, ctx.currentTime, FADE);
      const opened = await host.source(next);
      source.node.disconnect();
      source.stop();
      source = opened;
      source.node.connect(output);
      output.gain.setTargetAtTime(1, ctx.currentTime + 6 * FADE, FADE);
    },
    stop: () => { source.stop(); source.node.disconnect(); },
  };
}

function outputChain(host: PatchHost, node: PatchNode): Chain {
  const ctx = host.context, input = bus(ctx), mute = new GainNode(ctx, { gain: node.data.muted ? 0 : 1 });
  input.connect(mute).connect(host.destination);
  return {
    inputs: { in: input }, delay: () => 0, tick: () => undefined, set: () => undefined,
    async data(n) { mute.gain.setTargetAtTime(n.data.muted ? 0 : 1, ctx.currentTime, FADE); },
    stop: () => mute.disconnect(),
  };
}

/** A MIDI input node: its source's messages (a device, or the app's own) go out on its cables as they arrive. */
async function midiInputChain(host: PatchHost, node: PatchNode): Promise<Chain> {
  const send = new Set<MidiListener>(), emit: MidiListener = (data, time) => { for (const l of send) l(data, time); };
  const open = async (value: string) => (value === NO_MIDI ? { stop: () => undefined } : await (host.midiSource?.(value, emit) ?? openMidiInput(value, emit)));
  let current = String(node.data.source ?? NO_MIDI), source = await open(current);
  return {
    inputs: {}, send, delay: () => 0, tick: () => undefined, set: () => undefined,
    async data(n) {
      const next = String(n.data.source ?? NO_MIDI);
      if (next === current) return;
      current = next;
      source.stop();
      source = await open(next);
    },
    stop: () => source.stop(),
  };
}

/** A MIDI output node: what its cables bring goes to its device at each message's time; `sent` hears it too. */
function midiOutputChain(node: PatchNode, sent: (data: Uint8Array, time: number) => void): Chain {
  const open = (value: string) => (value === NO_MIDI ? Promise.resolve(null) : openMidiOutput(value));
  let current = String(node.data.device ?? NO_MIDI), sink = open(current);
  return {
    inputs: {}, delay: () => 0, tick: () => undefined, set: () => undefined,
    receive: (_port, data, time) => { void sink.then((s) => s?.send(data, time)); sent(data, time); },
    async data(n) {
      const next = String(n.data.device ?? NO_MIDI);
      if (next === current) return;
      current = next;
      void sink.then((s) => s?.stop());
      sink = open(next);
    },
    stop: () => void sink.then((s) => s?.stop()),
  };
}

/** The parameters of a module that runs on the main thread (a recorder, the MIDI transformer): each knob's value,
 * moved by the sum of its cables in its knob's scale (modulation.ts), as Live.modulate moves a module's. A cabled
 * parameter's sum is read through an AnalyserNode when the module asks for the value. */
function mainParams(ctx: BaseAudioContext, spec: ControlSpec, knobs: Record<string, number>) {
  const inputs = new Map<string, { sum: GainNode; tap: AnalyserNode; uses: number }>(), last = new Float32Array(32);
  const specOf = (name: string) => spec.params.find((p) => p.name === name);
  const value = (name: string): number => {
    const p = specOf(name), base = knobs[name] ?? p?.default ?? 0, input = inputs.get(name);
    if (!p || !input?.uses) return base;
    input.tap.getFloatTimeDomainData(last);
    return modulated(paramRange(p), base, Number.isFinite(last[31]) ? last[31]! : 0);
  };
  return {
    value,
    values: (): Record<string, number> => Object.fromEntries(spec.params.map((p) => [p.name, value(p.name)])),
    set: (name: string, v: number) => { knobs[name] = v; },
    async param(name: string): Promise<AudioNode> {
      if (!specOf(name)) throw new Error(`${spec.name} has no parameter ${name}`);
      let input = inputs.get(name);
      if (!input) {
        const sum = bus(ctx, 1), tap = new AnalyserNode(ctx, { fftSize: 32 });
        sum.connect(tap);
        inputs.set(name, input = { sum, tap, uses: 0 });
      }
      input.uses++;
      return input.sum;
    },
    release: (name: string) => { const input = inputs.get(name); if (input) input.uses = Math.max(0, input.uses - 1); },
    stop: () => { for (const input of inputs.values()) input.sum.disconnect(); },
  };
}

/** A recorder node (src/ui/recorders): its view's recorder attached to the patch's context. The sample recorder hears
 * its audio input through a graph-input bridge and plays into its output; the MIDI recorder hears its MIDI input and
 * sends on its MIDI output. Its one parameter, the playback position, is its knob moved by its cables, read when a
 * pass starts. */
async function recorderChain(host: PatchHost, view: NodeView): Promise<Chain> {
  const ctx = host.context, rec = view.recorder!, medium = rec.medium, params = mainParams(ctx, view.spec!, view.params());
  const position = () => params.value('position');
  const common = {
    delay: () => 0, tick: () => undefined, async data() { /* a recorder's settings live in its view */ },
    set: params.set, knob: (param: string) => knobOf(view, param), param: params.param, release: params.release,
  };
  if (medium.kind === 'sample') {
    const input = bus(ctx), output = bus(ctx), bridge = await graphInput(ctx, { channels: 2, frames: 131072 });
    input.connect(bridge.node);
    rec.attach({ context: ctx, position, input: bridge, output } as RecorderIo);
    return { ...common, inputs: { in: input }, output, stop: () => { rec.attach(null); bridge.close(); input.disconnect(); output.disconnect(); params.stop(); } };
  }
  const send = new Set<MidiListener>(), midi = medium as MidiMedium;
  rec.attach({ context: ctx, position, send: (data: Uint8Array, time: number) => { for (const l of send) l(data, time); } } as RecorderIo);
  return { ...common, inputs: {}, send, receive: (_port, data, time) => midi.receive(data, time), stop: () => { rec.attach(null); params.stop(); } };
}

/** The MIDI transformer node (src/midi/transform.ts): each message heard goes out transformed on its MIDI output, at
 * once, stamped with its time; the settings are read per message, the cables included. Its monitor (the view's roll)
 * sees both. */
function transformerChain(host: PatchHost, view: NodeView): Chain {
  const params = mainParams(host.context, view.spec!, view.params()), send = new Set<MidiListener>();
  const transformer = new MidiTransformer((Math.random() * 2 ** 32) >>> 0);
  return {
    inputs: {}, send, delay: () => 0, tick: () => view.monitor?.tick(), async data() { /* its settings live in its view */ },
    set: params.set, knob: (param) => knobOf(view, param), param: params.param, release: params.release,
    receive: (_port, data, time) => {
      const at = time || performance.now(), out = transformer.process(data, at, params.values());
      view.monitor?.heard({ data, time: at }, out);
      for (const m of out) for (const l of send) l(m.data, m.time);
    },
    stop: () => params.stop(),
  };
}

/** A value cable's conditioning (modulation.ts ModOptions): its source's value v in the parameter's units in at
 * `input`, toTurn(v) - toTurn(base) out of `output`, which the cable's gain, its amount, scales. Subtracting the base
 * here rather than in the engine lets the cable fade in and out like any other: at amount 1 the parameter is v, at
 * 0.5 halfway between the knob and v. A WaveShaperNode maps the value onto the knob's turn (8193 points over the
 * range, exact on a linear knob such as a note's); a ConstantSourceNode subtracts the base's turn. */
interface ValueInput {
  input: AudioNode;
  output: AudioNode;
  close(): void;
}

/** Parameter inputs of a running module: per parameter a sum of its cables, bridged into a ring the module reads.
 * `kind` decides which parameters are events a cable fires (config.ts cableEvent); `start` holds the knobs' values,
 * which `rebase` follows, for the value cables. */
function paramInputs(ctx: BaseAudioContext, processor: Processor, live: Live, kind: string, start: Record<string, number>) {
  const used = new Map<string, Promise<{ sum: GainNode; bridge: Bridge; uses: number }>>(), bases = { ...start };
  const values = new Map<string, Set<{ base: ConstantSourceNode; range: ParamRange }>>();
  return {
    rebase(name: string, value: number): void {
      bases[name] = value;
      for (const v of values.get(name) ?? []) v.base.offset.setValueAtTime(-toTurn(v.range, value), ctx.currentTime);
    },
    valueInput(name: string): ValueInput | null {
      const p = processor.spec.params.find((q) => q.name === name);
      if (!p || cableEvent(name, kind) || !(p.max > p.min)) return null;
      const range = paramRange(p), span = p.max - p.min, n = 8193;
      // v onto the shaper's -1 to 1, then its turn, less the base's turn
      const scale = new GainNode(ctx, { gain: 2 / span, channelCount: 1, channelCountMode: 'explicit' });
      const shift = new ConstantSourceNode(ctx, { offset: -1 - (2 * p.min) / span });
      const shaper = new WaveShaperNode(ctx, { curve: Float32Array.from({ length: n }, (_, k) => toTurn(range, p.min + (span * k) / (n - 1))), channelCount: 1, channelCountMode: 'explicit' });
      const base = new ConstantSourceNode(ctx, { offset: -toTurn(range, bases[name] ?? p.default) }), output = bus(ctx, 1);
      scale.connect(shaper);
      shift.connect(shaper);
      shaper.connect(output);
      base.connect(output);
      shift.start();
      base.start();
      const entry = { base, range }, set = values.get(name) ?? new Set();
      values.set(name, set.add(entry));
      return {
        input: scale, output,
        close: () => {
          set.delete(entry);
          for (const c of [shift, base]) c.stop();
          for (const x of [scale, shift, shaper, base, output]) x.disconnect();
        },
      };
    },
    async param(name: string): Promise<AudioNode> {
      let p = used.get(name);
      if (!p) {
        const spec = processor.spec.params.find((q) => q.name === name);
        if (!spec) throw new Error(`${processor.spec.name} has no parameter ${name}`);
        p = graphInput(ctx, { channels: 1, frames: MOD_FRAMES }).then((bridge) => {
          const sum = bus(ctx, 1);
          sum.connect(bridge.node);
          live.modulate(name, bridge.rings[0]!, paramRange(spec), cableEvent(name, kind) ? { event: true } : undefined);
          return { sum, bridge, uses: 0 };
        });
        used.set(name, p);
      }
      const input = await p;
      input.uses++;
      return input.sum;
    },
    release(name: string): void {
      void used.get(name)?.then((input) => {
        if (--input.uses > 0 || used.get(name) === undefined) return;
        used.delete(name);
        live.modulate(name, null);
        input.bridge.close();
        input.sum.disconnect();
      });
    },
  };
}

/** A module node: its inputs summed into the module's rings, its output through the live route into the node's output;
 * a modulator's and a follower's output is a control signal instead. */
async function moduleChain(host: PatchHost, node: PatchNode, view: NodeView, midi: boolean): Promise<Chain> {
  const ctx = host.context, processor = await host.processor(node.type), { spec } = processor;
  const has = (id: string) => node.ports.some((p) => p.id === id);
  // a producer with a MIDI cable starts silent: the voice plays its notes (src/midi/voice.ts)
  const map = has(MIDI) ? VOICES[spec.name] : undefined, start = view.params();
  const voice = map ? new MidiVoice(map, start) : null;
  if (voice && midi) for (const e of voice.silence()) start[e.param] = e.value;
  const keyed = has('key'), mix = has('in1'), control = has('mod'), generator = !has('in') && !mix;
  const channels = spec.inputs ?? 2;
  const inputs: Record<string, AudioNode> = {};
  let dry: AudioNode | null = null, into: AudioNode | null = null;
  if (keyed || mix) {
    // the main input and the key, or the mixer's slots, each a stereo pair of the module's input channels
    const pairs = keyed ? ['in', 'key'] : Array.from({ length: MIX_PORTS }, (_, k) => `in${k + 1}`);
    const merge = new ChannelMergerNode(ctx, { numberOfInputs: channels });
    pairs.forEach((id, k) => {
      const b = inputs[id] = bus(ctx), split = new ChannelSplitterNode(ctx, { numberOfOutputs: 2 });
      b.connect(split);
      split.connect(merge, 0, 2 * k);
      split.connect(merge, 1, 2 * k + 1);
    });
    into = merge;
    dry = inputs[keyed ? 'in' : 'in1']!;
  } else if (!generator) {
    // a mono module hears the downmix
    into = dry = inputs.in = bus(ctx, Math.min(2, channels));
  }
  // The rings first, the bridge into them last, once the module and its route run (see route.ts: a bridge started
  // before them would queue frames for good).
  const rings = generator ? [] : audioRings(channels, 16384);
  const sample = spec.name === 'sample_source' || spec.name === 'lm1' ? await host.sample?.(spec.name) : undefined;
  const live = await processor.live(ctx, { channels: 2, params: start, capacity: view.capacity(), input: rings, frames: 16384, sample });
  // a sequencer's steps as MIDI notes on its MIDI output (the arp: ./arp-out.ts)
  const notesOut = node.ports.some((p) => p.direction === 'output' && p.type === 'midi') ? await arpOut(ctx, processor, live) : null;
  for (const e of view.sequence?.() ?? []) live.control.set(e.param, e.value);
  host.started?.(live);
  // the view hears that its module plays (a curve editor's cursor), from the context time of its first frame
  announcePlay(view.el, { context: ctx, start: ctx.currentTime });
  // which parameters are events: a modulator's and a producer's, not an effect's (stutter's gate is a length)
  const params = paramInputs(ctx, processor, live, control || generator ? 'modulator' : 'effect', start), notes = liveVoice(ctx, live, voice, voice !== null && midi);
  const set = (name: string, value: number) => { notes.set(name, value); params.rebase(name, value); };
  // a module's own MIDI map (an effect MIDI controls: defuss_reverb), or an instrument, which takes every message as
  // bytes (src/instrument.ts); and the Clear its view asks for (bind.ts RESET_EVENT)
  const own = has(MIDI) && spec.midi ? liveMidiMap(ctx, live, spec.midi, view.el)
    : has(MIDI) && takesMidi(live) ? { receive: (_port: string, data: Uint8Array, time: number) => live.receive(data, time), stop() {} } : null;
  const clear = () => void live.control.reset();
  view.el.addEventListener(RESET_EVENT, clear);
  let bridge: Bridge | null = null;
  const closeAll: (() => void)[] = [() => notesOut?.stop(), () => live.close(), () => bridge?.close(), () => announceStop(view.el), () => own?.stop(), () => view.el.removeEventListener(RESET_EVENT, clear)];
  try {
    if (control) {
      // a control signal: the module's first output channel
      const out = await graphOutput(ctx, { rings: live.output });
      closeAll.push(() => out.close());
      const split = new ChannelSplitterNode(ctx, { numberOfOutputs: live.output.length }), signal = bus(ctx, 1);
      out.node.connect(split);
      split.connect(signal, 0);
      if (into) {
        bridge = await graphInput(ctx, { rings });
        into.connect(bridge.node);
      }
      // the window's screen: the signal's last 2 s, from the samples that arrived since the frame before (an analyser
      // holds the newest 4096, 85 ms, more than a frame's)
      const reader = new AnalyserNode(ctx, { fftSize: 4096 }), sample = new Float32Array(4096), history = new Float32Array(HISTORY);
      const canvas = view.el.querySelector<HTMLCanvasElement>('.dap-screen canvas');
      signal.connect(reader);
      let latest = 0, read = ctx.currentTime, carry = 0;
      const value = () => latest;
      const tick = () => {
        reader.getFloatTimeDomainData(sample);
        latest = Number.isFinite(sample[4095]!) ? sample[4095]! : 0;
        const fresh = Math.min(4096, Math.round((ctx.currentTime - read) * ctx.sampleRate) + carry);
        read = ctx.currentTime;
        const points = Math.floor(fresh / STRIDE);
        carry = fresh - points * STRIDE;
        history.copyWithin(0, points);
        for (let k = 0; k < points; k++) { const v = sample[4096 - fresh + (k + 1) * STRIDE - 1]!; history[HISTORY - points + k] = Number.isFinite(v) ? v : 0; }
        if (!canvas?.isConnected) return;
        let lo = 0, hi = 1;
        for (const v of history) { if (v < lo) lo = v; if (v > hi) hi = v; }
        series(canvas, [history], lo, hi, null, ['mod out']);
      };
      return {
        inputs, control: signal, value, ...params, ...notes, ...(notesOut ? { send: notesOut.send, plugSend: notesOut.plugSend } : {}), set, knob: (param) => knobOf(view, param), delay: () => null, tick,
        async data() { /* a module's settings live in its view */ },
        stop: () => { for (const c of closeAll) c(); signal.disconnect(); for (const n of Object.values(inputs)) n.disconnect(); },
      };
    }
    const output = bus(ctx);
    const from = { get frames() { return bridge?.frames ?? 0; } };
    // A level-change tacho (gate, limiter, multiband compressor) reads the module's own output before the switches, as
    // its card's does: with the match on, what is heard has the input's loudness by design.
    const change = view.el.querySelector('[data-tacho="change"]');
    let wet: SharedArrayBuffer[] | AudioNode = live.output, held: (() => number) | undefined, level: (() => void) | null = null;
    if (change && dry && !mix) {
      const out = await graphOutput(ctx, { rings: live.output }), moduleTap = new AnalyserNode(ctx, { fftSize: 2048 }), inTap = new AnalyserNode(ctx, { fftSize: 2048 });
      closeAll.push(() => out.close());
      const a = new Float32Array(2048), b = new Float32Array(2048);
      out.node.connect(moduleTap);
      dry.connect(inTap);
      wet = out.node;
      held = () => from.frames - out.frames;
      level = () => {
        if (!change.isConnected) return;
        moduleTap.getFloatTimeDomainData(a);
        inTap.getFloatTimeDomainData(b);
        const inDb = rmsDb(b);
        if (inDb > -70) tacho()?.value(change, Math.max(-24, Math.min(12, rmsDb(a) - inDb)));
      };
    }
    // the dry path is the input the module hears; the mixer and a generator have none to switch to
    const route: LiveRoute = await routeLive(ctx, view.el, held ? { dry, wet, held } : { dry: mix ? null : dry, wet, from }, output);
    closeAll.push(() => route.stop());
    if (into) {
      bridge = await graphInput(ctx, { rings });
      into.connect(bridge.node);
    }
    // the window's out screen: what the node plays
    const tap = new AnalyserNode(ctx, { fftSize: 4096, smoothingTimeConstant: 0.6 }), canvas = view.el.querySelector<HTMLCanvasElement>('.dap-screen:not([data-before]) canvas');
    output.connect(tap);
    return {
      inputs, output, ...params, ...notes, ...(own ? { receive: own.receive } : {}), set, knob: (param) => knobOf(view, param), delay: () => route.delay(),
      tick: () => { route.tick(); level?.(); if (canvas?.isConnected) spectrum(canvas, tap); },
      async data() { /* a module's settings live in its view */ },
      stop: () => {
        for (const c of closeAll) c();
        output.disconnect();
        for (const n of Object.values(inputs)) n.disconnect();
      },
    };
  } catch (e) {
    for (const c of closeAll) c();
    throw e;
  }
}

/** An analyzer's input, passed on unchanged: where its cables end and start. */
function through(ctx: BaseAudioContext): { inputs: Record<string, AudioNode>; output: AudioNode; bus: GainNode } {
  const b = bus(ctx);
  return { inputs: { in: b }, output: b, bus: b };
}

/** A meter node (peak, loudness, correlation, pitch): the module hears the node's input in the AudioWorklet, and its
 * view shows the newest frame of its outputs; the input passes on unchanged. */
async function meterChain(host: PatchHost, node: PatchNode, view: NodeView): Promise<Chain> {
  const ctx = host.context, processor = await host.processor(node.type), channels = processor.spec.inputs ?? 2, { inputs, output, bus: input } = through(ctx);
  const rings = audioRings(channels, 16384);
  const live = await processor.live(ctx, { channels: 2, params: view.params(), capacity: view.capacity(), input: rings, frames: 16384 });
  host.started?.(live);
  const readings = new RingReader(live.output), feed = bus(ctx, Math.min(2, channels));
  // the bridge last, once the module runs (see moduleChain)
  const bridge = await graphInput(ctx, { rings }).catch((e: unknown) => { live.close(); throw e; });
  input.connect(feed).connect(bridge.node);
  // its screen shows what it hears, as its card's does
  const tap = new AnalyserNode(ctx, { fftSize: 4096, smoothingTimeConstant: 0.6 }), canvas = view.el.querySelector<HTMLCanvasElement>('.dap-screen canvas'), label = view.el.querySelector('[data-screen-label]');
  input.connect(tap);
  if (label) label.textContent = 'in';
  return {
    inputs, output, delay: () => 0,
    tick: () => {
      const r = readings.read();
      if (r[0]!.length) view.reading?.(r.map((c) => c[c.length - 1]!));
      if (canvas?.isConnected) spectrum(canvas, tap);
    },
    set: (name, value) => void live.control.set(name, value),
    async data() { /* a module's settings live in its view */ },
    stop: () => { live.close(); bridge.close(); feed.disconnect(); input.disconnect(); },
  };
}

/** An analysis tool's node (FFT, taps, chords, notes, key, tempo): the node's input, mixed to mono, reaches the main
 * thread through a ring, and the tool's live analysis (its view file's) reads it on every frame, as its docs card
 * does; an option changed in the window restarts the analysis with it. The input passes on unchanged. */
async function toolChain(host: PatchHost, view: NodeView, live: (h: ToolHost) => Promise<ToolRun>): Promise<Chain> {
  const ctx = host.context, { inputs, output, bus: input } = through(ctx), el = view.el;
  const bridge = await graphInput(ctx, { channels: 1, frames: 65536 }), mono = bus(ctx, 1), reader = new RingReader(bridge.rings);
  input.connect(mono).connect(bridge.node);
  const tap = new AnalyserNode(ctx, { fftSize: 2048 });
  input.connect(tap);
  const status = el.querySelector('[data-status]'), label = el.querySelector('[data-screen-label]');
  const toolHost: ToolHost = {
    rate: ctx.sampleRate, read: () => reader.read()[0]!.slice(), tap, root: el,
    canvas: el.querySelector<HTMLCanvasElement>('.dap-screen canvas')!, result: el.querySelector<HTMLElement>('[data-result]')!,
    say: (text) => { if (status) status.textContent = text; }, label: (text) => { if (label) label.textContent = text; },
  };
  let run: ToolRun | null = null, stopped = false, starting: Promise<void> = Promise.resolve();
  const start = () => (starting = starting.then(async () => {
    run?.stop();
    run = null;
    if (stopped) return;
    const next = await live(toolHost);
    if (stopped) next.stop();
    else { run = next; toolHost.say('Listening…'); }
  }).catch((e: Error) => toolHost.say(`Could not start: ${e.message}`)));
  // a select or a switch changes once; a knob reports its committed turn (knob-change), as the card listens
  const changed = (e: Event) => {
    const target = e.target as Element, knob = target.closest('.knob');
    if ((e as CustomEvent).detail?.committed === false) return;
    if (e.type === 'change' ? !knob && target.matches('[data-option]') : !!knob?.querySelector('[data-option]')) void start();
  };
  el.addEventListener('change', changed);
  el.addEventListener('knob-change', changed);
  try { await start(); } catch { /* reported on the view */ }
  return {
    inputs, output, delay: () => 0, tick: () => run?.tick(), set: () => undefined,
    async data() { /* a tool's options live in its view */ },
    stop: () => {
      stopped = true;
      run?.stop();
      el.removeEventListener('change', changed);
      el.removeEventListener('knob-change', changed);
      bridge.close();
      mono.disconnect();
      input.disconnect();
    },
  };
}

const knobOf = (view: NodeView, param: string) => view.el.querySelector(`[data-param="${CSS.escape(param)}"]`)?.closest<HTMLElement>('.knob') ?? null;

/** A cable as it plays: audio, one gain; parameters, one gain per target parameter. */
interface Cable {
  from: AudioNode;
  gains: Map<string, GainNode>;
  /** A value cable's conditioning per target (ValueInput), between `from` and the target's gain. */
  values?: Map<string, ValueInput>;
  /** A parameter cable's ends: the modulator, and the node whose parameters it moves. */
  source?: string;
  to?: string;
}

export class PatchEngine {
  private readonly chains = new Map<string, Chain>();
  private readonly cables = new Map<string, Cable>();
  /** MIDI cables: each one's way to stop listening. */
  private readonly midiCables = new Map<string, () => void>();
  /** Hears every message a MIDI output node sends (its node shows them). */
  onMidi?: (node: string, data: Uint8Array, time: number) => void;
  private queue: Promise<void> = Promise.resolve();
  private stopped = false;
  /** The knobs that show rings, by node and parameter. */
  private readonly ringed = new Map<string, Set<string>>();
  private doc: PatchDoc;

  private constructor(private readonly host: PatchHost, doc: PatchDoc) {
    this.doc = doc;
  }

  /** Builds `doc` in the host's context and plays it; a failure stops what was built and rejects. */
  static async start(host: PatchHost, doc: PatchDoc): Promise<PatchEngine> {
    const engine = new PatchEngine(host, doc);
    try {
      await engine.apply(doc, [...doc.nodes.map((node): PatchOp => ({ op: 'add', node })), ...doc.edges.map((edge): PatchOp => ({ op: 'connect', edge }))]);
    } catch (e) {
      engine.stop();
      throw e;
    }
    return engine;
  }

  /** Applies `ops` (from model.diff) after the batches before them; `doc` is the document they lead to. */
  apply(doc: PatchDoc, ops: readonly PatchOp[]): Promise<void> {
    this.doc = doc;
    const run = this.queue.then(async () => {
      for (const o of ops) {
        if (this.stopped) return;
        if (o.op === 'disconnect') this.unplug(o.edge.id);
        else if (o.op === 'remove') { this.showRings(o.node.id, true); this.chains.get(o.node.id)?.stop(); this.chains.delete(o.node.id); }
        else if (o.op === 'add') await this.add(o.node);
        else if (o.op === 'connect') await this.plug(o.edge);
        else if (o.op === 'retarget') await this.retarget(o.edge);
        else await this.chains.get(o.node.id)?.data(o.node);
      }
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Called on every screen frame (ui/draw `animate`, 20 a second): the routes' delay readings, the level readouts, the out screens, and where each
   * cable moves the knobs it targets now. */
  tick(): void {
    for (const c of this.chains.values()) c.tick();
    const knob = shadcn()?.knob;
    if (!knob) return;
    for (const [node, params] of this.ringed) for (const param of params) {
      const el = this.chains.get(node)?.knob?.(param);
      if (!el) continue;
      const values: Record<string, number | null> = {};
      for (const [id, c] of this.cables) if (c.to === node && c.gains.has(param)) values[id] = this.chains.get(c.source!)?.value?.() ?? null;
      knob.modulate(el, values);
    }
  }

  /** Seconds from the input to the output along the slowest audio path; null before it is known. */
  delay(): number | null {
    return chainDelay(this.doc, (id) => this.chains.get(id)?.delay() ?? null);
  }

  /** Each node's delay in seconds (null before its first reading). */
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

  /** Stops every node; the host closes its context or keeps it. */
  stop(): void {
    this.stopped = true;
    // showRings deletes the entry it clears, which a Map's iteration allows
    for (const node of this.ringed.keys()) this.showRings(node, true);
    for (const c of this.chains.values()) { try { c.stop(); } catch { /* a node of a closed context */ } }
    for (const off of this.midiCables.values()) off();
    this.chains.clear();
    this.cables.clear();
    this.midiCables.clear();
  }

  private async add(node: PatchNode): Promise<void> {
    const chain = node.type === INPUT ? await inputChain(this.host, node) : node.type === OUTPUT ? outputChain(this.host, node)
      : node.type === MIDI_INPUT ? await midiInputChain(this.host, node) : node.type === MIDI_OUTPUT ? midiOutputChain(node, (data, time) => this.onMidi?.(node.id, data, time))
      : await this.module(node, this.doc.edges.some((e) => e.target.node === node.id && cableType(this.doc, e) === 'midi'));
    if (this.stopped) return chain.stop();
    this.chains.set(node.id, chain);
  }

  /** A module node's chain: a recorder's, the transformer's, a tool's, a meter's, or a module's that plays (its view
   * says which); `midi` when a MIDI cable will drive it. */
  private async module(node: PatchNode, midi: boolean): Promise<Chain> {
    const view = await this.host.view(node.id);
    return view.recorder ? recorderChain(this.host, view) : view.monitor ? transformerChain(this.host, view) : view.live ? toolChain(this.host, view, view.live)
      : view.reading ? meterChain(this.host, node, view) : moduleChain(this.host, node, view, midi);
  }

  private async plug(edge: PatchEdge): Promise<void> {
    if (this.cables.has(edge.id) || this.midiCables.has(edge.id)) return;
    const source = this.chains.get(edge.source.node), target = this.chains.get(edge.target.node);
    if (!source || !target) return;
    if (cableType(this.doc, edge) === 'midi') {
      // a MIDI cable passes each message on as it is, at its time
      const port = edge.target.port, listen: MidiListener = (data, time) => target.receive?.(port, data, time);
      if (!source.send || !target.receive) return;
      source.send.add(listen);
      source.plugSend?.(1);
      target.plugMidi?.(1);
      this.midiCables.set(edge.id, () => { source.send!.delete(listen); source.plugSend?.(-1); target.plugMidi?.(-1); });
      return;
    }
    if (isParamCable(this.doc, edge)) {
      if (!source.control || !target.param) return;
      const cable: Cable = { from: source.control, gains: new Map(), source: edge.source.node, to: edge.target.node };
      this.cables.set(edge.id, cable);
      await this.retarget(edge);
      return;
    }
    const from = source.output, to = target.inputs[edge.target.port];
    if (!from || !to) return;
    const gain = new GainNode(this.host.context, { gain: 0 });
    from.connect(gain).connect(to);
    gain.gain.setTargetAtTime(1, this.host.context.currentTime, FADE);
    this.cables.set(edge.id, { from, gains: new Map([['', gain]]) });
  }

  /** A parameter cable's targets: new ones fade in, gone ones fade out, kept ones glide to their new amount. */
  private async retarget(edge: PatchEdge): Promise<void> {
    const cable = this.cables.get(edge.id), target = this.chains.get(edge.target.node);
    if (!cable || !target?.param) return;
    const now = this.host.context.currentTime, want = new Map((edge.data?.targets ?? []).map((t) => [t.param, t.amount]));
    for (const [param, gain] of cable.gains) if (!want.has(param)) {
      cable.gains.delete(param);
      const value = cable.values?.get(param);
      cable.values?.delete(param);
      this.fadeOut(value?.output ?? cable.from, gain, () => { target.release?.(param); this.closeValue(cable.from, value); });
    }
    // a value source's cable sets the parameter (VALUE_SOURCES), through the target's value input
    const valued = VALUE_SOURCES.has(this.doc.nodes.find((n) => n.id === edge.source.node)?.type ?? '');
    for (const [param, amount] of want) {
      const gain = cable.gains.get(param);
      if (gain) { gain.gain.setTargetAtTime(amount, now, FADE); continue; }
      const into = await target.param(param).catch(() => null);
      if (!into || this.stopped || this.cables.get(edge.id) !== cable) { if (into) target.release?.(param); continue; }
      const g = new GainNode(this.host.context, { gain: 0, channelCount: 1, channelCountMode: 'explicit' });
      const value = valued ? target.valueInput?.(param) ?? null : null;
      if (value) {
        cable.from.connect(value.input);
        (cable.values ??= new Map()).set(param, value);
      }
      (value?.output ?? cable.from).connect(g).connect(into);
      g.gain.setTargetAtTime(amount, this.host.context.currentTime, FADE);
      cable.gains.set(param, g);
    }
    this.showRings(edge.target.node);
  }

  /** The rings on node `node`'s knobs: one per parameter cable that moves the knob, its source's title and its amount
   * (defuss-shadcn's knob draws the range and, from tick, where the source moves the knob now). `clear` takes them all
   * off, for a node or an engine that stops. */
  private showRings(node: string, clear = false): void {
    const chain = this.chains.get(node), knob = shadcn()?.knob;
    if (!chain?.knob || !knob) return;
    const want = new Map<string, KnobRing[]>();
    if (!clear) for (const [id, c] of this.cables) if (c.to === node) {
      const edge = this.doc.edges.find((e) => e.id === id), title = this.doc.nodes.find((n) => n.id === c.source)?.title ?? c.source!;
      for (const t of edge?.data?.targets ?? []) if (c.gains.has(t.param)) want.set(t.param, [...(want.get(t.param) ?? []), { id, label: title, amount: t.amount }]);
    }
    for (const param of new Set([...(this.ringed.get(node) ?? []), ...want.keys()])) {
      const el = chain.knob(param);
      if (!el) continue;
      knob.rings(el, want.get(param) ?? []);
      if (!want.has(param)) knob.modulate(el, null);
    }
    if (want.size) this.ringed.set(node, new Set(want.keys()));
    else this.ringed.delete(node);
  }

  private unplug(id: string): void {
    const midi = this.midiCables.get(id);
    if (midi) { midi(); this.midiCables.delete(id); return; }
    const cable = this.cables.get(id);
    if (!cable) return;
    this.cables.delete(id);
    const target = cable.to ? this.chains.get(cable.to) : undefined;
    for (const [param, gain] of cable.gains) {
      const value = cable.values?.get(param);
      this.fadeOut(value?.output ?? cable.from, gain, () => { if (param) target?.release?.(param); this.closeValue(cable.from, value); });
    }
    if (cable.to) this.showRings(cable.to);
  }

  /** Takes a value cable's conditioning out of the graph. */
  private closeValue(from: AudioNode, value: ValueInput | undefined): void {
    if (!value) return;
    try { from.disconnect(value.input); } catch { /* not connected any more */ }
    value.close();
  }

  /** Fades `gain` out and takes it out of the graph after the fade (8 time constants: below -69 dB). */
  private fadeOut(from: AudioNode, gain: GainNode, then: () => void): void {
    gain.gain.setTargetAtTime(0, this.host.context.currentTime, FADE);
    setTimeout(() => {
      // a node removed meanwhile has already cut its output loose
      try { from.disconnect(gain); } catch { /* not connected any more */ }
      gain.disconnect();
      then();
    }, 8 * FADE * 1000);
  }
}
