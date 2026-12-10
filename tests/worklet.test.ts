/** The DSP worklet processor's control records on parameters that a cable modulates (plans/01-existing-processors-
 * 20261210-bfd26955.md A1). The processor under test is the one src/worklet.ts registers, on real Wasm and real
 * ringbuf.js rings; only the AudioWorkletGlobalScope names it reads are supplied, as plans/audit/probe.mjs does. */
import { beforeAll, describe, expect, test } from 'bun:test';
import { RingBuffer } from 'ringbuf.js';
import { envelope } from '../src/modulators/envelope.ts';
import { interpolator } from '../src/modulators/interpolator.ts';
import type { ParamRange } from '../src/modulation.ts';
import { render } from '../src/offline.ts';
import type { Processor } from '../src/processor.ts';
import { DSP, type DspOptions, type ModulateMessage } from '../src/protocol.ts';
import { audioRings, Control, controlRing, statusBuffer } from '../src/rings.ts';
import { paramId } from '../src/spec.ts';

interface Port { onmessage: ((e: { data: unknown }) => void) | null; postMessage(data: unknown): void }
type Ctor = new (o: { processorOptions: DspOptions }) => { readonly port: Port; process(): boolean };
const registered = new Map<string, Ctor>();

beforeAll(async () => {
  Object.assign(globalThis, {
    AudioWorkletProcessor: class { readonly port: Port = { onmessage: null, postMessage() {} }; },
    registerProcessor: (name: string, ctor: Ctor) => registered.set(name, ctor),
    sampleRate: 48000,
    currentFrame: 0,
  });
  await import('../src/worklet.ts');
});

const UNIT: ParamRange = { min: 0, max: 1, scale: { kind: 'linear' } };

/** One DSP processor of `p` with one channel and `frames` of ring room, fed and drained as the audio thread would. */
async function node(p: Processor, params: Record<string, number>, frames: number) {
  const inputs = p.spec.inputs ?? 1;
  const input = audioRings(Math.max(1, inputs), frames).slice(0, inputs);
  const output = audioRings(p.spec.outputs ?? inputs, frames);
  const control = controlRing(), status = statusBuffer();
  const dsp = new (registered.get(DSP)!)({ processorOptions: {
    module: await p.load(), channels: 1, capacity: 0, input, output, control, status,
    params: Object.entries(params).map(([n, v]): [number, number] => [paramId(p.spec, n, v), v]),
  } });
  const feeds = input.map((r) => new RingBuffer(r, Float32Array));
  const drain = new RingBuffer(output[0]!, Float32Array);
  const cables: { ring: RingBuffer; signal: Float32Array }[] = [];
  const out = new Float32Array(frames);
  let fed = 0, got = 0;
  const send = (data: ModulateMessage) => dsp.port.onmessage!({ data });
  return {
    out,
    control: new Control(p.spec, control, status, params),
    /** Plugs a one-channel ring into `name` as Live.modulate does; `run` feeds it `signal` in step with the input.
     * `base` is the message's value for the parameter, which the processor uses only if it holds none. */
    plug(name: string, signal: Float32Array, range = UNIT, base = p.spec.params.find((q) => q.name === name)!.default) {
      const [ring] = audioRings(1, frames);
      cables.push({ ring: new RingBuffer(ring!, Float32Array), signal });
      send({ modulate: { id: paramId(p.spec, name, 0), ring: ring!, base, range } });
    },
    unplug(name: string) {
      send({ modulate: { id: paramId(p.spec, name, 0), ring: null, base: 0, range: UNIT } });
    },
    /** Feeds `n` frames (silence in, the cables' next values) and runs one process() call. */
    run(n: number) {
      for (const f of feeds) f.push(new Float32Array(n));
      for (const c of cables) c.ring.push(c.signal.subarray(fed, fed + n));
      fed += n;
      dsp.process();
      got += drain.pop(out.subarray(got));
    },
  };
}

const firstAt = (x: Float32Array, value: number) => x.findIndex((v) => v === value);

describe('worklet: control records on a modulated parameter', () => {
  // VERIFIED (plans/audit/baseline.json, rerun on Node 26.13.1): before the fix, a zero cable moved this change to frame 0.
  const frames = [-1, 0, 1, 63, 64, 127, 128, 136, 191, 192, 299];
  for (const partition of [[512], [100, 37, 163, 212]]) {
    test(`a future set lands on its frame with and without a zero cable (blocks ${partition.join('+')})`, async () => {
      for (const frame of frames) {
        for (const cabled of [false, true]) {
          const n = await node(interpolator, { value: 0, time: 0 }, 512);
          if (cabled) n.plug('value', new Float32Array(512));
          expect(n.control.set('value', 1, frame)).toBe(true);
          for (const k of partition) n.run(k);
          expect([frame, cabled, firstAt(n.out, 1)]).toEqual([frame, cabled, Math.max(0, frame)]);
        }
      }
    });
  }

  test('two records queued before either is due land on their own frames under a cable', async () => {
    const n = await node(interpolator, { value: 0, time: 0 }, 256);
    n.plug('value', new Float32Array(256));
    n.control.set('value', 0.25, 70);
    n.control.set('value', 0.5, 150);
    n.run(256);
    expect([n.out[69], n.out[70], n.out[149], n.out[150]]).toEqual([0, 0.25, 0.25, 0.5]);
  });

  test("a cable's amount moves the set value, which changes on its frame", async () => {
    const n = await node(interpolator, { value: 0.25, time: 0 }, 256);
    n.plug('value', new Float32Array(256).fill(0.5));
    n.control.set('value', 0.375, 192);
    n.run(256);
    expect([n.out[0], n.out[191], n.out[192], n.out[255]]).toEqual([0.75, 0.75, 0.875, 0.875]);
  });

  test('unplugging restores the value set by then, not one due later', async () => {
    const n = await node(interpolator, { value: 0, time: 0 }, 256);
    n.plug('value', new Float32Array(256).fill(0.5));
    n.control.set('value', 1, 192);
    n.run(128);
    n.unplug('value');
    n.run(128);
    expect([n.out[127], n.out[128], n.out[191], n.out[192]]).toEqual([0.5, 0, 0, 1]);
  });

  test("plugging keeps the processor's own value over the message's when a set is still due", async () => {
    const n = await node(interpolator, { value: 0, time: 0 }, 256);
    n.control.set('value', 1, 192);
    n.plug('value', new Float32Array(256), UNIT, 1); // the value the main thread set last, due at 192
    n.run(256);
    expect(firstAt(n.out, 1)).toBe(192);
  });

  test('records on one frame keep their order while a cable is plugged', async () => {
    const heard = async (order: 'gate,reset' | 'reset,gate') => {
      const n = await node(envelope, { attack: 0 }, 512);
      n.plug('sustain', new Float32Array(512));
      if (order === 'gate,reset') { n.control.set('gate', 1, 100); n.control.reset(100); }
      else { n.control.reset(100); n.control.set('gate', 1, 100); }
      for (let k = 0; k < 4; k++) n.run(128);
      return n.out[300];
    };
    // VERIFIED (render, same events): gate then reset leaves the envelope closed; reset then gate opens it.
    expect([await heard('gate,reset'), await heard('reset,gate')]).toEqual([0, 1]);
  });
});

describe('render: modulation', () => {
  test('a zero signal leaves the output as without one, a set landing on its frame', async () => {
    const input = [new Float32Array(512)];
    const events = [{ frame: 192, param: 'value', value: 1 }];
    const plain = await interpolator.render({ sampleRate: 48000, input, params: { value: 0, time: 0 }, events });
    const zero = await interpolator.render({
      sampleRate: 48000, input, params: { value: 0, time: 0 }, events,
      modulation: { value: { signal: new Float32Array(512), range: UNIT } },
    });
    expect(firstAt(zero[0]!, 1)).toBe(192);
    expect(zero[0]).toEqual(plain[0]!);
  });

  test('equals a live processor fed the same signal and records in 64-frame steps', async () => {
    const length = 1024;
    const signal = Float32Array.from({ length }, (_, i) => 0.4 * Math.sin(i / 37));
    const events = [{ frame: 100, param: 'value', value: 0.5 }, { frame: 640, param: 'value', value: 0.125 }];
    const [offline] = await render(interpolator.spec, {
      sampleRate: 48000, input: [new Float32Array(length)], params: { value: 0.25, time: 0 }, events,
      modulation: { value: { signal, range: UNIT } },
    });
    const n = await node(interpolator, { value: 0.25, time: 0 }, length);
    n.plug('value', signal);
    for (const e of events) n.control.set(e.param, e.value, e.frame);
    for (let at = 0; at < length; at += 64) n.run(64);
    expect(Array.from(n.out)).toEqual(Array.from(offline!));
    expect(new Set(offline).size).toBeGreaterThan(8);
  });

  test('rejects a signal for an unknown parameter', async () => {
    await expect(render(interpolator.spec, {
      sampleRate: 48000, input: [new Float32Array(64)], modulation: { nope: { signal: new Float32Array(64) } },
    })).rejects.toThrow(RangeError);
  });
});
