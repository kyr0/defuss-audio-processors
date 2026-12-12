/** Mixer slots, the pan node, tap tempo, sample preparation and the pitch shaper facades (plans/01-existing-
 * processors-20261210-bfd26955.md A6, A7). */
import { describe, expect, test } from 'bun:test';
import { tapTempo } from '../src/clock.ts';
import type { Curve } from '../src/curve.ts';
import { pitchShifter } from '../src/effects/pitch_shifter.ts';
import { mixEvents, mixSlots, slotGain, type MixSlot } from '../src/mix.ts';
import { renderRack, type RackDoc } from '../src/rack.ts';
import { dftAt } from '../src/response.ts';
import { prepareSample } from '../src/samples.ts';
import { formantShiftRack, pitchShaperRack } from '../src/shapers.ts';

const SR = 48000;
const noise = (n: number, seed: number) => { let s = seed; return Float32Array.from({ length: n }, () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32 - 0.5) * 0.5); };
const sine = (n: number, hz: number, level = 0.5) => Float32Array.from({ length: n }, (_, i) => level * Math.sin((2 * Math.PI * hz * i) / SR));
const same = (a: Float32Array, b: Float32Array) => a.length === b.length && a.every((v, i) => v === b[i]);

describe('pan node', () => {
  const x = [noise(4800, 1), noise(4800, 2)];
  const pan = (p: number) => renderRack({ nodes: [{ id: 'p', kind: 'pan', pan: p }], audio: [{ from: 'input', to: 'p' }, { from: 'p', to: 'output' }] }, { sampleRate: SR, processors: {}, input: x });
  test('the centre copies the input bit for bit; the far side falls along a quarter sine, the near side stays', async () => {
    const [l, r] = await pan(0);
    expect(same(l!, x[0]!) && same(r!, x[1]!)).toBe(true);
    const [l2, r2] = await pan(-0.5);
    expect(same(l2!, x[0]!)).toBe(true);
    expect(r2!.every((v, i) => Math.abs(v - x[1]![i]! * Math.SQRT1_2) < 1e-7)).toBe(true);
    const [l3] = await pan(1);
    expect(l3!.every((v) => v === 0)).toBe(true);
  });
  test('a pan outside [-1, 1] is refused', () => {
    expect(() => renderRack({ nodes: [{ id: 'p', kind: 'pan', pan: 1.5 }], audio: [] }, { sampleRate: SR, processors: {}, input: x })).toThrow('pan outside');
  });
});

describe('mixer slots', () => {
  const sa = sine(9600, 300), sb = sine(9600, 500);
  /** Two sources from the input, 300 Hz on the left and 500 Hz on the right, each hard panned to its side so a slot's
   * sound is on one channel; slots sum into the output, an aux bus too. */
  const rack = (slots: MixSlot[]): RackDoc => {
    const mix = mixSlots(slots, 'output');
    return {
      nodes: [{ id: 'a', kind: 'pan', pan: -1 }, { id: 'b', kind: 'pan', pan: 1 }, { id: 'aux', kind: 'gain', gain: 1 }, ...mix.nodes],
      audio: [{ from: 'input', to: 'a' }, { from: 'input', to: 'b' }, { from: 'aux', to: 'output' }, ...mix.audio],
    };
  };
  const run = (slots: MixSlot[], events = [] as ReturnType<typeof mixEvents>) => renderRack(rack(slots), { sampleRate: SR, processors: {}, input: [sa, sb], events });
  const near = (y: Float32Array, f: (i: number) => number, tolerance = 1e-6) => y.every((v, i) => Math.abs(v - f(i)) < tolerance);
  test('levels sum plainly and nothing limits the sum: slots at 0.8 and 1.5 on one source give 2.3 times it', async () => {
    const [l, r] = await run([{ id: 'one', from: 'a', level: 0.8 }, { id: 'two', from: 'a', level: 1.5 }, { id: 'three', from: 'b' }]);
    expect(near(l!, (i) => 2.3 * sa[i]!) && near(r!, (i) => sb[i]!)).toBe(true);
    expect(Math.max(...l!)).toBeGreaterThan(1.1);
  });
  test('mute silences a slot, a solo silences the others; mixEvents changes them on a frame and the level glides 5 ms', async () => {
    expect(slotGain({ id: 'x', from: 'a', mute: true }, [])).toBe(0);
    const solo: MixSlot[] = [{ id: 'one', from: 'a' }, { id: 'two', from: 'b', solo: true }];
    const [l, r] = await run(solo);
    expect(l!.every((v) => v === 0) && near(r!, (i) => sb[i]!)).toBe(true);
    // the solo lifted on frame 4800: slot one fades in over 240 frames
    const [m] = await run(solo, mixEvents([{ id: 'one', from: 'a' }, { id: 'two', from: 'b' }], 4800));
    expect(m![4799]).toBe(0);
    expect(Math.abs(m![4800 + 120]! - 0.5 * sa[4920]!)).toBeLessThan(0.01);
    expect(near(m!.subarray(5040), (i) => sa[5040 + i]!)).toBe(true);
  });
  test('a send after the pan follows the level; a pre send does not', async () => {
    const post = await run([{ id: 'one', from: 'a', level: 0, send: { to: 'aux', level: 1 } }]);
    expect(post[0]!.every((v) => v === 0)).toBe(true);
    const [pre] = await run([{ id: 'one', from: 'a', level: 0, send: { to: 'aux', level: 0.5, pre: true } }]);
    expect(near(pre!, (i) => 0.5 * sa[i]!)).toBe(true);
    expect(() => mixSlots([{ id: 's', from: 'a' }, { id: 's', from: 'b' }], 'output')).toThrow('two slots');
  });
});

describe('tapTempo', () => {
  test('the median interval: steady taps at 0.5 s give 120 BPM, a missed tap and a double tap left out', () => {
    expect(tapTempo([0, 0.5, 1, 1.5])).toBeCloseTo(120, 9);
    expect(tapTempo([0, 0.49, 1.0, 2.0, 2.51, 3.0])).toBeCloseTo(120, 0);
    expect(tapTempo([0, 0.5, 0.52, 1.0, 1.5, 2.0])).toBeCloseTo(120, 0);
    expect(() => tapTempo([0, 1])).toThrow('three taps');
  });
});

describe('prepareSample', () => {
  // 442.5 Hz: the 0.2 s cut from 0.1 s starts on a crest and ends half a period on, near a trough
  const x = sine(48000, 442.5);
  test('a cut fades in and out where its ends are not silent, keeps the rate, and is refused outside the recording', () => {
    const { sampleRate, channels: [y] } = prepareSample({ sampleRate: SR, channels: [x] }, { start: 0.1, end: 0.3 });
    expect(sampleRate).toBe(SR);
    expect(y!.length).toBe(9600);
    expect(Math.abs(y![0]!)).toBeLessThan(Math.abs(x[4800]!) / 200);
    expect(Math.abs(y![9599]!)).toBeLessThan(Math.abs(x[14399]!) / 200);
    expect(y![4800]).toBe(x[9600]!);
    const silent = new Float32Array(1000);
    silent[500] = 1;
    expect(same(prepareSample({ sampleRate: SR, channels: [silent] }).channels[0]!, silent)).toBe(true);
    expect(() => prepareSample({ sampleRate: SR, channels: [x] }, { start: 0.5, end: 0.4 })).toThrow('start before its end');
    expect(() => prepareSample({ sampleRate: SR, channels: [x] }, { end: 2 })).toThrow('a cut from 0');
  });
  test('a loop\'s seam: its last frame leads into its first as the recording does, where the plain cut jumps', () => {
    const cut = { start: 0.1, end: 0.3 };
    const plain = x.slice(4800, 14400), looped = prepareSample({ sampleRate: SR, channels: [x] }, { ...cut, loop: true }).channels[0]!;
    expect(Math.abs(plain[0]! - plain[9599]!)).toBeGreaterThan(0.9);
    // the last frame is the frame before the start, but for 1/241 of the plain end (a 240-frame fade)
    expect(Math.abs(looped[9599]! - x[4799]!)).toBeLessThan(0.005);
    expect(looped.subarray(0, 9600 - 240).every((v, i) => v === x[4800 + i])).toBe(true);
  });
});

describe('pitch shaper facades', () => {
  const held = (y: number): Curve => ({ format: 'defuss-curve', version: 1, domain: 'unipolar', rate: { hz: 1 }, points: [{ id: 'a', x: 0, y, segment: 'hold' }] });
  const processors = { 'effects/pitch_shifter': pitchShifter };
  const level = (y: Float32Array, hz: number, from: number) => { const { re, im } = dftAt(y.subarray(from, from + 9600), SR, [hz]); return Math.hypot(re[0]!, im[0]!); };
  test('a curve held at its full value moves a 440 Hz sine up an octave at 12 semitones', async () => {
    const x = sine(4 * SR, 440), [y] = await renderRack(pitchShaperRack({ curve: held(1), semitones: 12, sync: 'free' }), { sampleRate: SR, processors, input: [x, x] });
    expect(level(y!, 880, 2 * SR)).toBeGreaterThan(10 * level(y!, 440, 2 * SR));
  });
  test('the formant facade holds the pitch and moves formantShift; more than the range is refused', () => {
    const doc = formantShiftRack({ curve: held(1), semitones: 6, params: { semitones: 5 } });
    expect(doc.nodes.find((n) => n.id === 'shifter')).toMatchObject({ params: { semitones: 0 } });
    expect(doc.mod![0]).toMatchObject({ param: 'formantShift', amount: 0.25 });
    expect(() => pitchShaperRack({ curve: held(1), semitones: 30 })).toThrow('at most 24');
  });
});
