import { describe, expect, test } from 'bun:test';
import { RingBuffer } from 'ringbuf.js';
import { delayLine } from '../src/effects/delay_line.ts';
import { Engine } from '../src/engine.ts';
import { createEngine } from '../src/offline.ts';
import { onepoleFilter } from '../src/filters/onepole_filter.ts';
import { plate } from '../src/effects/plate.ts';
import type { Processor } from '../src/processor.ts';
import { audioRings, Control, controlRing, RECORD, statusBuffer } from '../src/rings.ts';
import { ramp, RESET, type ParamEvent, type ResetEvent } from '../src/spec.ts';
import { trapezoidalSvf } from '../src/filters/trapezoidal_svf.ts';
import { envelope } from '../src/modulators/envelope.ts';
import { impulse, noise, same, SR } from './dsp.ts';
import { processors, wasmFiles } from './modules.ts';
import { fixture, runCase } from './vital.ts';
import { compileWasm } from './cc.ts';
import { pathToFileURL } from 'node:url';
import { render } from '../src/offline.ts';

const ALL: Processor[] = processors;
const byName = (name: string) => ALL.find((p) => p.spec.name === name)!;
const inputFor = (p: Processor, length: number) =>
  Array.from({ length: p.spec.inputs ?? 2 }, (_, c) => noise(length, c + 1, 0.5));
/** render() arguments for `length` frames: noise input, or a frame count for a generator. */
const source = (p: Processor, length: number) => (p.spec.inputs === 0 ? { frames: length } : { input: inputFor(p, length) });

describe('every processor', () => {
  for (const p of ALL) {
    const { spec } = p;

    test(`${spec.name}: the Wasm module agrees with the spec on params and channels`, async () => {
      const engine = new Engine(await p.load(), SR, 2, 0.1);
      expect(engine.paramCount).toBe(spec.params.length);
      expect(engine.inputs.length).toBe(spec.inputs ?? 2);
      expect(engine.outputs.length).toBe(spec.outputs ?? 2);
    });

    test(`${spec.name}: spec defaults are the module's defaults`, async () => {
      const input = source(p, 2048);
      const plain = await p.render({ sampleRate: SR, ...input });
      const params = Object.fromEntries(spec.params.map((q) => [q.name, q.default]));
      const explicit = await p.render({ sampleRate: SR, ...input, params });
      plain.forEach((c, i) => expect(same(c, explicit[i]!)).toBe(true));
    });

    test(`${spec.name}: the module clamps every param to the spec's [min, max]`, async () => {
      const input = source(p, 1024);
      for (const q of spec.params)
        for (const [outside, bound] of [[q.max + 1000, q.max], [q.min - 1000, q.min]] as const) {
          const a = await p.render({ sampleRate: SR, ...input, params: { [q.name]: outside }, capacity: spec.capacity?.max && 0.5 });
          const b = await p.render({ sampleRate: SR, ...input, params: { [q.name]: bound }, capacity: spec.capacity?.max && 0.5 });
          a.forEach((c, i) => expect(same(c, b[i]!)).toBe(true));
        }
    });

    test(`${spec.name}: any split into process calls gives the same samples, events included`, async () => {
      const length = 5000;
      const input = inputFor(p, length);
      const q = spec.params[spec.params.length - 1];
      const events = q ? [
        { frame: 777, param: q.name, value: (q.min + q.max) / 2 },
        { frame: 3001, param: q.name, value: q.default },
      ] : [];
      const whole = await p.render({ sampleRate: SR, ...source(p, length), events });
      const engine = createEngine(spec, await p.load(), SR, spec.inputs === 0 ? spec.outputs ?? 1 : 2);
      for (const e of events) engine.schedule(e.frame, spec.params.indexOf(q!), e.value);
      const out = engine.outputs.map(() => new Float32Array(length));
      let seed = 7;
      for (let at = 0; at < length; ) {
        seed = (seed * 1103515245 + 12345) % 2 ** 31;
        const n = Math.min(length - at, 1 + (seed % engine.block));
        engine.inputs.forEach((b, c) => b.set(input[c]!.subarray(at, at + n)));
        engine.process(n);
        engine.outputs.forEach((b, c) => out[c]!.set(b.subarray(0, n), at));
        at += n;
      }
      whole.forEach((c, i) => expect(same(c, out[i]!)).toBe(true));
    });
  }
});

test('every Wasm module imports nothing, and every processor is found', async () => {
  expect(wasmFiles.length).toBeGreaterThanOrEqual(processors.length + 2); // + the FFT and the resampler
  for (const file of wasmFiles)
    expect({ file, imports: WebAssembly.Module.imports(new WebAssembly.Module(await Bun.file(file).arrayBuffer())) }).toEqual({ file, imports: [] });
});

describe('generators (spec.inputs 0)', () => {
  const { wasm, stderr } = compileWasm('tests/generator/ramp.c');
  const ramp = { name: 'ramp', wasm: pathToFileURL(wasm), inputs: 0, outputs: 1, params: [{ name: 'step', default: 1, min: 0, max: 10 }] };

  test('render takes frames instead of input and applies events on their sample', async () => {
    expect(stderr).toBe('');
    const [y] = await render(ramp, { sampleRate: SR, frames: 600, tail: 0.001, events: [{ frame: 300, param: 'step', value: 2 }] });
    expect(y!.length).toBe(648);
    expect([y![0], y![299], y![300], y![301], y![647]]).toEqual([0, 299, 300, 302, 300 + 2 * 347]);
  });

  test('a generator rejects input, a processor rejects frames', async () => {
    await expect(render(ramp, { sampleRate: SR, input: [impulse(4)] })).rejects.toThrow(/generator/);
    await expect(render(ramp, { sampleRate: SR, frames: 1.5 })).rejects.toThrow(/whole number/);
    await expect(render({ ...ramp, outputs: undefined }, { sampleRate: SR, frames: 4 })).rejects.toThrow(/outputs/);
    await expect(render(processors[0]!.spec, { sampleRate: SR, input: [impulse(4), impulse(4)], frames: 4 })).rejects.toThrow(/only for generators/);
  });
});

describe('events and engine', () => {
  test('a parameter event changes the output from exactly its frame', async () => {
    const input = [noise(4096)];
    const base = await trapezoidalSvf.render({ sampleRate: SR, input });
    const [moved] = await trapezoidalSvf.render({ sampleRate: SR, input, events: [{ frame: 1000, param: 'cutoff', value: 5000 }] });
    expect(same(moved!.subarray(0, 1000), base[0]!.subarray(0, 1000))).toBe(true);
    expect(moved![1000]).not.toBe(base[0]![1000]);
  });

  test('a reset record clears state at its frame', async () => {
    const engine = createEngine(delayLine.spec, await delayLine.load(), SR, 1, { time: 0.001 });
    engine.inputs[0]!.set(impulse(256));
    engine.schedule(40, RESET, 0);
    engine.process(256);
    expect(engine.outputs[0]!.every((v) => v === 0)).toBe(true); // the echo due at 48 was erased at 40
  });

  // This library's own designs return to a fresh instance on a reset at any frame. The Vital ports do as Vital does:
  // their 64-sample grid runs on, and some keep state (diode_filter its feedback highpass), see ARCH.md.
  test('a reset event at frame n gives the same samples from n on as a fresh render of the rest', async () => {
    const n = 1000; // inside a 256-frame block, off the 64-sample grid
    const x = noise(4096, 3, 0.5);
    const cases = [[trapezoidalSvf, { cutoff: 300, q: 4 }], [delayLine, { time: 0.01 }], [plate, { decay: 2 }]] as const;
    for (const [p, params] of cases) {
      const reset = await p.render({ sampleRate: SR, input: [x], params, events: [{ frame: n, reset: true }] });
      const plain = await p.render({ sampleRate: SR, input: [x], params });
      const fresh = await p.render({ sampleRate: SR, input: [x.subarray(n)], params });
      reset.forEach((c, k) => {
        expect({ p: p.spec.name, before: same(c.subarray(0, n), plain[k]!.subarray(0, n)), after: same(c.subarray(n), fresh[k]!) })
          .toEqual({ p: p.spec.name, before: true, after: true });
        expect(same(plain[k]!.subarray(n), fresh[k]!)).toBe(false); // the state the reset cleared
      });
    }
  });

  test('events on one frame apply in array order: a reset after a note-on cancels it', async () => {
    const gate = { frame: 1000, param: 'gate', value: 1 } as const;
    const reset = { frame: 1000, reset: true } as const;
    const early = { frame: 10, param: 'attack', value: 0.002 } as const; // listed between them, applied first
    const run = async (events: (ParamEvent | ResetEvent)[]) =>
      (await envelope.render({ sampleRate: SR, frames: 2048, params: { attack: 0.001 }, events }))[0]!;
    const resetFirst = await run([reset, early, gate]);
    const gateFirst = await run([gate, early, reset]);
    expect([resetFirst[1000], resetFirst[1001]! > 0]).toEqual([0, true]);
    expect(gateFirst.every((v) => v === 0)).toBe(true);
  });

  test("reset events replay Vital's recorded cases with a reset: the samples of reset records on the raw module", async () => {
    const cases = [['svf_filter', 'modulation'], ['sallen_key_filter', 'modulation'], ['dirty_filter', 'modulation'],
      ['diode_filter', 'modulation'], ['ladder_filter', 'modulation'], ['formant_filter', 'spread'], ['comb_filter', 'reset']];
    for (const [name, c] of cases) {
      const p = byName(name!);
      const f = fixture(`filters/${name}`, c!);
      const events = f.json.events.map((e) => (e.param === 'reset' ? { frame: e.frame, reset: true as const } : e));
      expect(events.some((e) => 'reset' in e)).toBe(true);
      const y = await p.render({ sampleRate: f.json.sampleRate, input: f.input!, params: f.json.params, events });
      runCase(p.spec, await p.load(), f).forEach((r, k) => expect({ name, same: same(y[k]!, r) }).toEqual({ name, same: true }));
    }
    const f = fixture('filters/comb_filter', 'reset');
    const [left] = await byName('comb_filter').render({
      sampleRate: f.json.sampleRate, input: f.input!, params: f.json.params, events: [{ frame: 1536, reset: true }],
    });
    expect(same(left!, f.output[0]!)).toBe(true); // Vital's own output, bit for bit
  });

  test('invalid events are rejected', async () => {
    const run = (events: object[]) =>
      trapezoidalSvf.render({ sampleRate: SR, input: [impulse(8)], events: events as (ParamEvent | ResetEvent)[] });
    await expect(run([{ frame: 1, reset: false }])).rejects.toThrow(/reset event is \{ frame, reset: true \}/);
    await expect(run([{ frame: 1, reset: true, param: 'cutoff', value: 100 }])).rejects.toThrow(/without param or value/);
    await expect(run([{ frame: 1, reset: true, value: 0 }])).rejects.toThrow(/without param or value/);
    await expect(run([{ frame: NaN, reset: true }])).rejects.toThrow(/frame NaN is not a finite number/);
    await expect(run([{ frame: Infinity, param: 'cutoff', value: 100 }])).rejects.toThrow(/not a finite number/);
    await expect(run([{ frame: 1, param: 'reset', value: 1 }])).rejects.toThrow(/unknown parameter "reset"/);
    // @ts-expect-error a reset event carries no param or value
    const mixed: ParamEvent | ResetEvent = { frame: 1, reset: true, param: 'cutoff', value: 100 };
    // @ts-expect-error reset is true or absent
    const off: ResetEvent = { frame: 1, reset: false };
    expect([mixed, off].length).toBe(2);
  });

  test('a late record applies at the next sample, like a direct set', async () => {
    const x = noise(256);
    const run = async (late: boolean) => {
      const engine = createEngine(onepoleFilter.spec, await onepoleFilter.load(), SR, 1);
      engine.inputs[0]!.set(x.subarray(0, 100));
      engine.process(100);
      if (late) engine.schedule(-1, 1, 50);
      else engine.set(1, 50);
      engine.inputs[0]!.set(x.subarray(100));
      engine.process(156);
      return engine.outputs[0]!.slice(0, 156);
    };
    expect(same(await run(true), await run(false))).toBe(true);
  });

  test('the record queue reports its room and refuses overflow', async () => {
    const engine = createEngine(onepoleFilter.spec, await onepoleFilter.load(), SR, 1);
    let accepted = 0;
    while (engine.schedule(10_000, 1, 50)) accepted++;
    expect(accepted).toBe(1024);
    expect(engine.free).toBe(0);
    expect(() => engine.process(engine.block + 1)).toThrow(RangeError);
  });

  test('invalid setups are rejected', async () => {
    const module = await onepoleFilter.load();
    expect(() => new Engine(module, 100, 1)).toThrow(/sample rate/);
    expect(() => new Engine(module, SR, 0)).toThrow(/channel/);
    await expect(onepoleFilter.render({ sampleRate: SR, input: [impulse(4)], params: { nope: 1 } })).rejects.toThrow(/unknown parameter/);
    await expect(onepoleFilter.render({ sampleRate: SR, input: [impulse(4)], params: { cutoff: NaN } })).rejects.toThrow(/not finite/);
    await expect(onepoleFilter.render({ sampleRate: SR, input: [impulse(4), impulse(5)] })).rejects.toThrow(/equal length/);
    await expect(plate.render({ sampleRate: SR, input: [impulse(4)], capacity: 11 })).rejects.toThrow(/maxPredelay/);
  });

  test('tail extends the output after the input ends', async () => {
    const [y] = await delayLine.render({ sampleRate: SR, input: [impulse(10)], params: { time: 2 ** -7 }, tail: 0.01 });
    expect(y!.length).toBe(10 + 480);
    expect(y![375]).toBe(1);
  });

  test('ramp steps every `step` frames and lands exactly on the target', () => {
    const events = ramp('cutoff', 100, 900, 1000, 100, 32);
    expect(events.map((e) => e.frame)).toEqual([1000, 1032, 1064, 1096, 1100]);
    expect(events.at(-1)!.value).toBe(900);
    expect(events[1]!.value).toBeCloseTo(100 + 800 * 0.32, 9);
    expect(() => ramp('cutoff', 0, 1, 0, 0)).toThrow(RangeError);
  });
});

describe('control ring', () => {
  const read = (sab: SharedArrayBuffer) => {
    const ring = new RingBuffer(sab, Float64Array);
    const out = new Float64Array(ring.available_read());
    ring.pop(out, out.length);
    return [...out];
  };

  test('set, reset and ramp write whole [frame, code, value] records', () => {
    const ring = controlRing(16);
    const status = statusBuffer();
    new Float64Array(status)[0] = 480;
    const control = new Control(trapezoidalSvf.spec, ring, status);
    expect(control.position).toBe(480);
    expect(control.set('cutoff', 200, 500)).toBe(true);
    expect(control.reset()).toBe(true);
    expect(control.ramp('cutoff', 400, 64, 32)).toBe(true);
    expect(read(ring)).toEqual([500, 1, 200, -1, RESET, 0, 480, 1, 200, 512, 1, 300, 544, 1, 400]);
    expect(() => control.set('q', Infinity)).toThrow(/not finite/);
  });

  test('a control ramp starts from the initial value, and a 1 s ramp at 48 kHz fits the default ring', () => {
    const ring = controlRing();
    const control = new Control(trapezoidalSvf.spec, ring, statusBuffer(), { cutoff: 300 });
    expect(control.ramp('cutoff', 800, SR)).toBe(true);
    const records = read(ring);
    expect(records.slice(0, 3)).toEqual([0, 1, 300]);
    expect(records.length).toBe((SR / 32 + 1) * RECORD);
  });

  test('a full ring rejects a record, and a ramp is all or nothing', () => {
    const ring = controlRing(2);
    const control = new Control(onepoleFilter.spec, ring, statusBuffer());
    expect(control.ramp('cutoff', 10, 96, 32)).toBe(false); // needs 4 records
    expect(control.set('mode', 1)).toBe(true);
    expect(control.set('mode', 0)).toBe(true);
    expect(control.set('mode', 1)).toBe(false);
    expect(read(ring).length).toBe(2 * RECORD);
  });

  test('audio rings hold the requested frames per channel', () => {
    const rings = audioRings(3, 1000);
    expect(rings.length).toBe(3);
    expect(new RingBuffer(rings[0]!, Float32Array).capacity()).toBe(1000);
    expect(() => audioRings(0)).toThrow(RangeError);
  });
});
