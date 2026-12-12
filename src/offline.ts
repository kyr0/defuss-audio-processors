/** Offline rendering: the engine driven from a plain loop, with each block's events queued just in time. The worklet
 * drives the same engine, so offline and live output agree sample for sample. VERIFIED: make e2e finds them identical
 * in Chromium 151. */

import { Engine, type Recording } from './engine.ts';
import { MOD_STEP, type ParamRange } from './modulation.ts';
import { paramId, RESET, type ParamEvent, type ProcessorSpec, type ResetEvent } from './spec.ts';

const modules = new Map<string, Promise<WebAssembly.Module>>();

/** Compiles a processor's Wasm binary once per URL: read from disk for file: URLs (Node, Bun), fetched otherwise. */
export function load(spec: Pick<ProcessorSpec, 'wasm'> & Partial<Pick<ProcessorSpec, 'name'>>): Promise<WebAssembly.Module> {
  const wasm = spec.wasm;
  if (!wasm) return Promise.reject(new Error(`${spec.name ?? 'this processor'} runs in its own package's engine: it has no Wasm module (src/instrument.ts)`));
  const href = wasm.href;
  let module = modules.get(href);
  if (!module) {
    module = (async () => {
      if (wasm.protocol === 'file:') {
        // Node >= 22.3 and Bun; not an import, so browser bundlers never try to resolve node:fs.
        const fs = globalThis.process?.getBuiltinModule?.('node:fs/promises') as typeof import('node:fs/promises') | undefined;
        if (!fs) throw new Error(`${href}: file: URLs need Node >= 22.3 or Bun`);
        return WebAssembly.compile(await fs.readFile(wasm));
      }
      const response = await fetch(wasm);
      if (!response.ok) throw new Error(`${href}: HTTP ${response.status}`);
      return WebAssembly.compile(await response.arrayBuffer());
    })();
    modules.set(href, module);
    module.catch(() => modules.delete(href));
  }
  return module;
}

export interface RenderOptions {
  sampleRate: number;
  /** One array per input channel, all the same length. A processor with fixed inputs (reverb: 1) needs exactly that;
   * a generator (spec.inputs 0) takes none. */
  input?: readonly Float32Array[];
  /** Frames a generator renders before the tail; only for processors without inputs. */
  frames?: number;
  /** Initial values by name; the rest keep their defaults. */
  params?: Readonly<Record<string, number>>;
  /** Sample-accurate parameter changes and resets; frames count from the first input sample and round to the nearest
   * one, a frame before 0 applies at the first sample, and events on one frame apply in array order. */
  events?: readonly (ParamEvent | ResetEvent)[];
  /** Seconds rendered after the input ends, with silent input (for delay and reverb tails). */
  tail?: number;
  /** Buffer seconds for processors with a capacity (longest delay or predelay); defaults to the spec's default. */
  capacity?: number;
  /** The recording a processor plays (sample_source), copied in before the first sample. */
  sample?: Recording;
  /** Control signals by parameter name, each moving its parameter as a parameter cable does live (Live.modulate):
   * read every MOD_STEP frames, each step taking the signal's value at its last frame. */
  modulation?: Readonly<Record<string, Modulation>>;
}

/** A control signal for one parameter (RenderOptions.modulation). */
export interface Modulation {
  /** One amount per frame, a share of the knob's turn (1 the whole turn up); past its end the last value holds. */
  signal: Float32Array;
  /** The knob range the amount turns in; default linear over the parameter's range, as Live.modulate. */
  range?: ParamRange;
  /** An event parameter the signal fires (modulation.ts ModOptions): written 1 when it rises to 0.5, 0 when it falls. */
  event?: boolean;
}

/** Validated instance setup shared by offline and live use: the engine with its initial parameters applied. */
export function createEngine(
  spec: ProcessorSpec,
  module: WebAssembly.Module,
  sampleRate: number,
  channels: number,
  params: Readonly<Record<string, number>> = {},
  capacity?: number,
): Engine {
  const engine = new Engine(module, sampleRate, channels, capacitySeconds(spec, capacity));
  for (const [name, value] of Object.entries(params)) engine.set(paramId(spec, name, value), value);
  return engine;
}

/** The smallest float32 number of seconds whose frames, ceil(seconds * sampleRate) in a module, hold `frames`: the
 * capacity a sample player (sample_source) is created with for a recording of `frames` frames. */
export function sampleCapacity(frames: number, sampleRate: number): number {
  const rate = Math.fround(sampleRate);
  let seconds = Math.fround(frames / rate);
  if (seconds * rate < frames) seconds = Math.fround(seconds * (1 + 2 ** -23)); // one float32 step up
  return seconds;
}

export function capacitySeconds(spec: ProcessorSpec, capacity?: number): number {
  if (!spec.capacity) return 0;
  const seconds = capacity ?? spec.capacity.default;
  if (!(seconds >= 0 && seconds <= spec.capacity.max))
    throw new RangeError(`${spec.name}.${spec.capacity.name}: ${seconds} outside [0, ${spec.capacity.max}]`);
  return seconds;
}

/** An event as an engine record (code = parameter id or RESET), its frame rounded as the engine rounds it. Rejects a
 * frame that is not a finite number (a NaN frame was never queued, which silently dropped its event), unknown names,
 * non-finite values, and a reset event with anything but `{ frame, reset: true }`. */
function record(spec: ProcessorSpec, e: ParamEvent | ResetEvent): { frame: number; code: number; value: number } {
  if (!Number.isFinite(e.frame)) throw new RangeError(`${spec.name}: event frame ${e.frame} is not a finite number`);
  const frame = Math.round(e.frame);
  if (e.reset === undefined) return { frame, code: paramId(spec, e.param, e.value), value: e.value };
  if (e.reset !== true || e.param !== undefined || e.value !== undefined)
    throw new RangeError(`${spec.name}: a reset event is { frame, reset: true }, without param or value`);
  return { frame, code: RESET, value: 0 };
}

/** Renders `input` through a fresh instance and returns one array per output channel, input length + tail long. */
export async function render(spec: ProcessorSpec, options: RenderOptions): Promise<Float32Array[]> {
  const { sampleRate } = options;
  const input = options.input ?? [];
  const generator = spec.inputs === 0;
  const length = generator ? options.frames ?? 0 : input[0]?.length ?? 0;
  if (generator && (input.length !== 0 || !(Number.isInteger(length) && length >= 0)))
    throw new RangeError(`${spec.name}: a generator takes no input and a whole number of frames`);
  if (generator && spec.outputs === undefined) throw new RangeError(`${spec.name}: a generator spec needs a fixed outputs count`);
  if (!generator && (input.length === 0 || input.some((c) => c.length !== length)))
    throw new RangeError(`${spec.name}: input needs at least one channel, all of equal length`);
  if (!generator && options.frames !== undefined) throw new RangeError(`${spec.name}: frames is only for generators`);
  if (spec.inputs !== undefined && input.length !== spec.inputs)
    throw new RangeError(`${spec.name}: takes ${spec.inputs} input channel(s), got ${input.length}`);
  const channels = generator ? spec.outputs! : input.length;
  const engine = createEngine(spec, await load(spec), sampleRate, channels, options.params, options.capacity);
  if (options.sample) engine.loadSample(options.sample);
  const mods = Object.entries(options.modulation ?? {}).map(([name, m]) => {
    const id = paramId(spec, name, 0), p = spec.params[id]!;
    engine.modulate(id, m.range ?? { min: p.min, max: p.max, scale: { kind: 'linear' } }, options.params?.[name] ?? p.default, { event: m.event ?? false });
    return { id, signal: m.signal };
  });
  // A stable sort, so events on one frame keep their array order; the engine's queue keeps it too.
  const events = (options.events ?? []).map((e) => record(spec, e)).sort((a, b) => a.frame - b.frame);
  const total = length + Math.round(Math.max(0, options.tail ?? 0) * sampleRate);
  const output = engine.outputs.map(() => new Float32Array(total));
  let next = 0;
  const step = mods.length ? MOD_STEP : engine.block;
  for (let at = 0; at < total; at += step) {
    const n = Math.min(step, total - at);
    for (const { id, signal } of mods) if (signal.length) engine.modulation(id, signal[Math.min(at + n, signal.length) - 1]!);
    // Queue only this block's events, so a long automation never overfills the engine's queue.
    while (next < events.length && events[next]!.frame < at + n) {
      const e = events[next++]!;
      if (!engine.schedule(e.frame, e.code, e.value)) throw new RangeError(`${spec.name}: too many events in one block`);
    }
    engine.inputs.forEach((buffer, c) => {
      const end = Math.min(at + n, length);
      if (at < end) buffer.set(input[c]!.subarray(at, end));
      buffer.fill(0, Math.max(0, end - at), n);
    });
    engine.process(n);
    engine.outputs.forEach((buffer, c) => output[c]!.set(buffer.subarray(0, n), at));
  }
  return output;
}
