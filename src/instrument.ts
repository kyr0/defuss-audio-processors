/** Instruments of other packages as producers of this one: defuss-va-synth's JL8000, LA-303, LS-101 and Vaccine B
 * (that package's src/instrument.ts facade, an optional peer). Each emulates its own board in its own engine: the
 * JL8000 and the Vaccine B run their CPUs in a Worker of their own, which this package's AudioWorklet cannot host.
 * So an instrument is not a Wasm module of this package: its spec has no `wasm`, `load()` rejects, and a rack cannot
 * hold it. It takes MIDI as bytes (InstrumentLive.receive, InstrumentRenderOptions.midi) and its parameters by name,
 * each of which the instrument turns into the MIDI its device takes.
 * Live, its audio node plays into a graph bridge (live.ts graphInput) that fills output rings, so a host plays it as
 * it plays a generator of this package: the bridge's frame k is written at context frame `first` + k, as a
 * generator's frame k is computed then (Live.first), and `control.set` at a frame sets the parameter at that context
 * time. Why the bridge rather than a Live whose output is the node: every host of a live processor (the docs cards,
 * the patch editor, the meters) reads its output rings and frame clock, which the bridge gives unchanged.
 * Parameter cables run on the main thread: every 10 ms the newest value of each cable moves its parameter as the
 * Wasm modules move theirs (modulation.ts modulated), and a change of the whole value sends it, since the instrument
 * takes whole values only.
 * VERIFIED: tests/producers/instruments.test.ts renders the instruments through it offline; e2e/run.ts plays them live
 * in Chromium, where a cutoff cable brightens the LA-303's notes. */
import { RingBuffer } from 'ringbuf.js';
import { graphInput, type Live, type LiveOptions } from './live.ts';
import { modulated, MOD_STEP, type ModOptions, type ParamRange } from './modulation.ts';
import type { RenderOptions } from './offline.ts';
import type { Processor } from './processor.ts';
import { audioRings, Control, controlRing, statusBuffer } from './rings.ts';
import { paramId, RESET, type ProcessorSpec } from './spec.ts';

/** The facade an instrument package gives (defuss-va-synth's Instrument), as far as this package uses it. Its shapes
 * are repeated here rather than imported, so the types do not need the optional peer. */
export interface InstrumentFacade {
  readonly spec: {
    readonly label: string;
    readonly params: readonly { name: string; label: string; default: number; min: number; max: number; unit?: string; values?: readonly string[] }[];
    readonly firmware: 'bundled' | 'required';
  };
  render(options: {
    sampleRate: number; frames: number; tail?: number; params?: Readonly<Record<string, number>>; firmware?: Uint8Array;
    events?: readonly ({ frame: number; param: string; value: number } | { frame: number; reset: true })[];
    midi?: readonly { frame: number; bytes: Uint8Array }[];
  }): Promise<Float32Array[]>;
  live(context: AudioContext, options?: { params?: Readonly<Record<string, number>>; firmware?: Uint8Array }): Promise<{
    readonly node: AudioNode;
    receive(data: ArrayLike<number>, time?: number): void;
    set(name: string, value: number, time?: number): void;
    close(): Promise<void>;
  }>;
}

/** What an instrument adds to the options of render() and live(). */
export interface InstrumentOptions {
  /** The firmware image to boot; default `firmware` of the instrument (InstrumentProcessor.firmware). */
  firmware?: Uint8Array;
}

/** Whole MIDI messages on frames of the output, for an instrument's render(). */
export interface InstrumentRenderOptions extends RenderOptions, InstrumentOptions {
  midi?: readonly { frame: number; bytes: Uint8Array }[];
}

export interface InstrumentLive extends Live {
  /** Plays one whole MIDI message (Web MIDI's bytes) at `time`, in ms on performance.now()'s clock (a Web MIDI
   * timestamp), or now when it is omitted, 0 or past. A message the instrument does not take is dropped. */
  receive(data: ArrayLike<number>, time?: number): void;
}

export interface InstrumentProcessor extends Processor {
  /** The instrument's own name (the facade's label), for a host's caption. */
  readonly label: string;
  /** 'required': live() and render() need a firmware image, the user's own (the Vaccine B). */
  readonly needs: 'bundled' | 'required';
  /** The image live() and render() boot when their options give none; a page sets it once the user picks a file. */
  firmware: Uint8Array | undefined;
  render(options: InstrumentRenderOptions): Promise<Float32Array[]>;
  live(context: BaseAudioContext, options?: LiveOptions & InstrumentOptions): Promise<InstrumentLive>;
}

export const isInstrument = (p: Processor): p is InstrumentProcessor => 'needs' in p;
/** A running instrument, which takes MIDI as bytes. */
export const takesMidi = (live: Live): live is InstrumentLive => 'receive' in live;

/** Milliseconds between two readings of the parameter cables. */
const CABLE_MS = 10;

/** The control of an instrument: a set or a reset goes to the instrument at its frame's context time, rather than
 * onto a control ring (no thread reads one). */
class InstrumentControl extends Control {
  constructor(
    spec: ProcessorSpec,
    initial: Readonly<Record<string, number>>,
    private readonly clock: { readonly frames: number },
    private readonly send: (code: number, value: number, frame: number) => void,
  ) {
    super(spec, controlRing(1), statusBuffer(), initial);
  }

  override get position(): number {
    return this.clock.frames;
  }

  override get busy(): number {
    return 0;
  }

  protected override push(frame: number, code: number, value: number): boolean {
    this.send(code, value, frame);
    return true;
  }
}

/** All notes off and all sound off on channel 1, the one the instruments hear (defuss-va-synth's midiInput). */
const PANIC = [Uint8Array.of(0xb0, 123, 0), Uint8Array.of(0xb0, 120, 0)];

/** `name` (this package's module name) playing `instrument`. */
export function instrument(name: string, facade: InstrumentFacade): InstrumentProcessor {
  const spec: ProcessorSpec = {
    name, inputs: 0, outputs: 2,
    params: facade.spec.params.map(({ name: n, default: d, min, max, unit, values }) => ({ name: n, default: d, min, max, ...(unit ? { unit } : {}), ...(values ? { values } : {}) })),
  };
  const firmwareOf = (self: InstrumentProcessor, options: InstrumentOptions) => {
    const image = options.firmware ?? self.firmware;
    if (!image && facade.spec.firmware === 'required') throw new Error(`${name}: needs your firmware image (${facade.spec.label} boots none of its own)`);
    return image ? { firmware: image } : {};
  };
  const self: InstrumentProcessor = {
    spec, label: facade.spec.label, needs: facade.spec.firmware, firmware: undefined,
    load: () => Promise.reject(new Error(`${name} runs in ${facade.spec.label}'s own engine: it has no Wasm module`)),

    async render(options) {
      if (options.input?.length) throw new RangeError(`${name}: a generator takes no input`);
      const { sampleRate } = options, frames = options.frames ?? 0, params = options.params ?? {};
      for (const [k, v] of Object.entries(params)) paramId(spec, k, v);
      const events = [...(options.events ?? [])];
      // a cable's signal, read every MOD_STEP frames as the Wasm modules read it, becomes the whole values it reaches
      for (const [param, m] of Object.entries(options.modulation ?? {})) {
        const p = spec.params[paramId(spec, param, 0)]!, range = m.range ?? { min: p.min, max: p.max, scale: { kind: 'linear' } };
        // the base follows the parameter's own events, as a knob moves a cabled parameter's base live
        const sets = events.filter((e) => !e.reset && e.param === param).sort((a, b) => a.frame - b.frame);
        const length = frames + Math.round((options.tail ?? 0) * sampleRate);
        let base = params[param] ?? p.default, next = 0, sent = m.event ? (base >= 0.5 ? 1 : 0) : Math.round(base);
        for (let at = 0; at < length; at += MOD_STEP) {
          while (next < sets.length && sets[next]!.frame <= at) base = sets[next++]!.value!;
          const v = modulated(range, base, m.signal[Math.min(at + MOD_STEP, m.signal.length) - 1] ?? 0);
          const value = m.event ? (v >= 0.5 ? 1 : 0) : Math.round(v);
          if (value === sent) continue;
          sent = value;
          events.push({ frame: at, param, value });
        }
      }
      // the instrument applies one frame's events in array order, so they go in frame order with ties kept
      events.sort((a, b) => a.frame - b.frame);
      return facade.render({
        sampleRate, frames, params, ...firmwareOf(self, options),
        ...(options.tail === undefined ? {} : { tail: options.tail }),
        events: events.map((e) => (e.reset ? { frame: e.frame, reset: true as const } : { frame: e.frame, param: e.param, value: e.value })),
        ...(options.midi ? { midi: options.midi } : {}),
      });
    },

    async live(context, options = {}) {
      if (!('getOutputTimestamp' in context)) throw new Error(`${name}: plays live on an AudioContext only (render() works offline)`);
      const params = options.params ?? {};
      for (const [k, v] of Object.entries(params)) paramId(spec, k, v);
      if (options.input?.length) throw new RangeError(`${name}: a generator takes no input`);
      const output = options.output ?? audioRings(2, options.frames);
      if (output.length !== 2) throw new RangeError(`${name}: needs 0 input and 2 output ring(s)`);
      const bridge = await graphInput(context, { rings: output });
      let played: Awaited<ReturnType<InstrumentFacade['live']>>;
      try {
        played = await facade.live(context as AudioContext, { params, ...firmwareOf(self, options) });
      } catch (e) {
        bridge.close();
        throw e;
      }
      played.node.connect(bridge.node);
      const ctx = context as AudioContext, rate = ctx.sampleRate;
      /** The performance.now() time at which context frame `frame` of the bridge's stream plays, or 0 for now. */
      const timeOf = (frame: number) => {
        const first = bridge.first;
        if (frame < 0 || first === null) return 0;
        const at = (first + frame) / rate, stamp = ctx.getOutputTimestamp();
        return stamp.performanceTime && stamp.contextTime !== undefined
          ? stamp.performanceTime + (at - stamp.contextTime) * 1000
          : performance.now() + (at - ctx.currentTime) * 1000;
      };
      // the parameter cables: per parameter its ring, its newest amount (held while the ring is empty) and the value
      // last sent
      const cables = new Map<string, { ring: RingBuffer; range: ParamRange; options: ModOptions; amount: number; sent: number }>(), scratch = new Float32Array(4096);
      // a set moves a cabled parameter's base, which the next reading of its cable sends moved
      const control = new InstrumentControl(spec, params, bridge, (code, value, frame) => {
        if (code === RESET) for (const bytes of PANIC) played.receive(bytes, timeOf(frame));
        else if (!cables.has(spec.params[code]!.name)) played.set(spec.params[code]!.name, value, timeOf(frame));
      });
      const timer = setInterval(() => {
        for (const [param, c] of cables) {
          for (let held = c.ring.available_read(); held > 0;) {
            const n = c.ring.pop(scratch, Math.min(held, scratch.length));
            if (n <= 0) break;
            c.amount = scratch[n - 1]!;
            held -= n;
          }
          const v = modulated(c.range, control.value(param), c.amount, c.options.depth ?? 0);
          const next = c.options.event ? (v >= 0.5 ? 1 : 0) : Math.round(v);
          if (next !== c.sent) played.set(param, (c.sent = next));
        }
      }, CABLE_MS);
      let closed = false;
      return {
        node: bridge.node, input: [], output, control,
        get first() { return bridge.first; },
        receive: (data, time) => played.receive(data, time),
        loadSample: () => Promise.reject(new RangeError(`${name} plays no recording`)),
        modulate(param, ring, range, opts = {}) {
          const p = spec.params[paramId(spec, param, 0)]!;
          if (!ring) { cables.delete(param); played.set(param, control.value(param)); return; }
          const base = control.value(param);
          // the value it holds now, so the first reading sends only a change
          cables.set(param, { ring: new RingBuffer(ring, Float32Array), range: range ?? { min: p.min, max: p.max, scale: { kind: 'linear' } }, options: opts, amount: 0, sent: opts.event ? (base >= 0.5 ? 1 : 0) : Math.round(base) });
        },
        close() {
          if (closed) return;
          closed = true;
          clearInterval(timer);
          cables.clear();
          played.node.disconnect();
          bridge.close();
          void played.close();
        },
      };
    },
  };
  return self;
}

