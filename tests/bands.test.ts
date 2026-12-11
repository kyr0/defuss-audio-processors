/** Multiband and modulation pieces of the rack (plans/01-existing-processors-20261210-bfd26955.md A4): the three-band
 * split, the width node, mapped modulation cables and trigger cables. */
import { describe, expect, test } from 'bun:test';
import { CROSSOVER, splitBands } from '../src/bands.ts';
import type { Curve } from '../src/curve.ts';
import { linkwitzRileyFilter } from '../src/filters/linkwitz_riley_filter.ts';
import { envelopeFollower } from '../src/modulators/envelope_follower.ts';
import { renderRack, type RackDoc, type RackNode } from '../src/rack.ts';

const SR = 48000;
const processors = { [CROSSOVER]: linkwitzRileyFilter, 'modulators/envelope_follower': envelopeFollower };
const noise = (n: number, seed: number) => { let s = seed; return Float32Array.from({ length: n }, () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32 - 0.5) * 0.5); };
const sine = (n: number, hz: number) => Float32Array.from({ length: n }, (_, i) => 0.5 * Math.sin((2 * Math.PI * hz * i) / SR));
const rms = (x: Float32Array, from: number) => Math.sqrt(x.subarray(from).reduce((a, v) => a + v * v, 0) / (x.length - from));
const peak = (x: Float32Array) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
const unit = { min: 0, max: 1, scale: { kind: 'linear' as const } };

/** The split into three gain nodes, summed at the output. */
const split = (gains: [number, number, number] = [1, 1, 1]): RackDoc => {
  const { nodes, audio } = splitBands('x', 'input', [200, 2000], ['low', 'mid', 'high']);
  return {
    nodes: [...nodes, ...(['low', 'mid', 'high'] as const).map((id, k) => ({ id, kind: 'gain' as const, gain: gains[k] }))],
    audio: [...audio, { from: 'low', to: 'output' }, { from: 'mid', to: 'output' }, { from: 'high', to: 'output' }],
  };
};
/** The reference: the two crossovers in cascade, each one's outputs summed (an allpass each). */
const cascade: RackDoc = {
  nodes: [{ id: 'a', kind: 'processor', processor: CROSSOVER, params: { cutoff: 200 } }, { id: 'b', kind: 'processor', processor: CROSSOVER, params: { cutoff: 2000 } }],
  audio: [{ from: 'input', to: 'a' }, { from: 'a', channel: 2, to: 'b' }, { from: 'a', to: 'b' }, { from: 'b', to: 'output' }, { from: 'b', channel: 2, to: 'output' }],
};

describe('splitBands', () => {
  test('left alone, the three bands sum to the cascade of the two crossovers\' allpasses within 2e-6', async () => {
    const x = [noise(24000, 1), noise(24000, 2)];
    const [a, b] = await Promise.all([renderRack(split(), { sampleRate: SR, processors, input: x }), renderRack(cascade, { sampleRate: SR, processors, input: x })]);
    for (let c = 0; c < 2; c++) expect(peak(a[c]!.map((v, i) => v - b[c]![i]!))).toBeLessThan(2e-6);
  });
  test('flat at both crossovers and between: a tone keeps its level within 0.01 dB', async () => {
    for (const hz of [200, 630, 2000]) {
      const x = sine(24000, hz), [y] = await renderRack(split(), { sampleRate: SR, processors, input: [x, x] });
      expect(Math.abs(20 * Math.log10(rms(y!, 12000) / rms(x, 12000)))).toBeLessThan(0.01);
    }
  });
  test('each band holds its own range: with the others at 0, low keeps 60 Hz and drops 6 kHz by over 60 dB; high the reverse', async () => {
    const level = async (gains: [number, number, number], hz: number) => {
      const x = sine(24000, hz), [y] = await renderRack(split(gains), { sampleRate: SR, processors, input: [x, x] });
      return 20 * Math.log10(rms(y!, 12000) / rms(x, 12000));
    };
    expect(await level([1, 0, 0], 60)).toBeGreaterThan(-0.1);
    expect(await level([1, 0, 0], 6000)).toBeLessThan(-60);
    expect(await level([0, 0, 1], 6000)).toBeGreaterThan(-0.1);
    expect(await level([0, 0, 1], 60)).toBeLessThan(-60);
  });
  test('crossovers out of order or range are refused', () => {
    expect(() => splitBands('x', 'input', [2000, 200], ['a', 'b', 'c'])).toThrow('low < high');
    expect(() => splitBands('x', 'input', [10, 200], ['a', 'b', 'c'])).toThrow('20 <= low');
  });
});

describe('a width node', () => {
  const doc = (width: number): RackDoc => ({ nodes: [{ id: 'w', kind: 'width', width }], audio: [{ from: 'input', to: 'w' }, { from: 'w', to: 'output' }] });
  const x = noise(4800, 3), y = noise(4800, 4);
  test('at 1 it copies the input bit for bit', async () => {
    const [l, r] = await renderRack(doc(1), { sampleRate: SR, processors, input: [x, y] });
    expect([l!.every((v, i) => v === x[i]), r!.every((v, i) => v === y[i])]).toEqual([true, true]);
  });
  test('mono stays mono at any width; L = -R scales by the width; 0 folds to mono; a hard-left hit splits (1 + w) / 2 and (1 - w) / 2', async () => {
    for (const w of [0, 0.5, 2]) {
      const [l, r] = await renderRack(doc(w), { sampleRate: SR, processors, input: [x, x] });
      expect(peak(l!.map((v, i) => v - x[i]!)) + peak(r!.map((v, i) => v - x[i]!))).toBeLessThan(1e-7);
      const minus = x.map((v) => -v), [l2, r2] = await renderRack(doc(w), { sampleRate: SR, processors, input: [x, minus] });
      expect(peak(l2!.map((v, i) => v - w * x[i]!)) + peak(r2!.map((v, i) => v + w * x[i]!))).toBeLessThan(1e-6);
      const hit = new Float32Array(4800);
      hit[100] = 1;
      const [l3, r3] = await renderRack(doc(w), { sampleRate: SR, processors, input: [hit, new Float32Array(4800)] });
      expect([l3![100], r3![100]]).toEqual([Math.fround((1 + w) / 2), Math.fround((1 - w) / 2)]);
    }
    const [l, r] = await renderRack(doc(0), { sampleRate: SR, processors, input: [x, y] });
    expect(l!.every((v, i) => v === r![i])).toBe(true);
  });
  test('a curve moves it per sample; its base takes width in [0, 4] only', async () => {
    const curve: Curve = { format: 'defuss-curve', version: 1, domain: 'unipolar', rate: { hz: 10 }, points: [{ id: 'a', x: 0, y: 0, segment: 'line' }, { id: 'b', x: 0.5, y: 1, segment: 'line' }] };
    const d: RackDoc = { nodes: [{ id: 'c', kind: 'curve', curve, sync: 'free' }, { id: 'w', kind: 'width', width: 0 }], audio: [{ from: 'input', to: 'w' }, { from: 'w', to: 'output' }],
      mod: [{ from: 'c', to: 'w', param: 'width', amount: 1, range: unit }] };
    const one = new Float32Array(4800).fill(1), zero = new Float32Array(4800), [l] = await renderRack(d, { sampleRate: SR, processors, input: [one, zero] });
    // hard left: L' = (1 + w) / 2 with w the curve: 0.5 at its start, 1 at its peak a twentieth of a second in
    expect(l![0]).toBeCloseTo(0.5, 6);
    expect(l![2400]).toBeCloseTo(1, 3);
    await expect(renderRack({ ...d, mod: [] }, { sampleRate: SR, processors, frames: 10, events: [{ frame: 0, kind: 'base', node: 'w', param: 'width', value: 5 }] })).rejects.toThrow('width in [0, 4]');
  });
});

describe('mapped modulation cables', () => {
  const held = (y: number, domain: 'unipolar' | 'bipolar' = 'unipolar'): Curve => ({ format: 'defuss-curve', version: 1, domain, rate: { hz: 1 }, points: [{ id: 'a', x: 0, y, segment: 'hold' }] });
  const gainOf = async (curve: Curve, map?: 'signed' | 'unsigned') => {
    const d: RackDoc = { nodes: [{ id: 'c', kind: 'curve', curve, sync: 'free' }, { id: 'g', kind: 'gain', gain: 0.5 }], audio: [{ from: 'input', to: 'g' }, { from: 'g', to: 'output' }],
      mod: [{ from: 'c', to: 'g', param: 'gain', amount: 0.25, range: unit, ...(map ? { map } : {}) }] };
    const one = new Float32Array(64).fill(1), [l] = await renderRack(d, { sampleRate: SR, processors, input: [one, one] });
    return l![10]!;
  };
  test('signed reads u as 2u - 1, unsigned reads s as (s + 1) / 2; unmapped as it is', async () => {
    expect(await gainOf(held(0.2))).toBeCloseTo(0.5 + 0.25 * 0.2, 6);
    expect(await gainOf(held(0.2), 'signed')).toBeCloseTo(0.5 + 0.25 * -0.6, 6);
    expect(await gainOf(held(-0.5, 'bipolar'), 'unsigned')).toBeCloseTo(0.5 + 0.25 * 0.25, 6);
  });
});

describe('trigger cables', () => {
  /** A one-shot ramp from 0 to 1 over one beat (0.5 s at 120 BPM), its value on a gain over a constant 1. */
  const ramp: Curve = { format: 'defuss-curve', version: 1, domain: 'unipolar', rate: { beats: 1 }, points: [{ id: 'a', x: 0, y: 0, segment: 'line' }, { id: 'b', x: 1, y: 1, segment: 'hold' }] };
  const shaped = (extra: Partial<RackDoc>): RackDoc => ({
    nodes: [{ id: 'c', kind: 'curve', curve: ramp, sync: 'oneshot' }, { id: 'g', kind: 'gain', gain: 0 }, ...(extra.nodes ?? [])],
    audio: [{ from: 'g', to: 'output' }, ...(extra.audio ?? [])],
    mod: [{ from: 'c', to: 'g', param: 'gain', amount: 1, range: unit }],
    triggers: extra.triggers ?? [],
  });
  test('a midi gate restarts a one-shot curve on each note-on frame', async () => {
    const d = shaped({ nodes: [{ id: 'keys', kind: 'midi' }], triggers: [{ from: 'keys', to: 'c' }] }), one = new Float32Array(48000).fill(1);
    // the gain hears a constant 1 from the input
    d.audio = [...d.audio, { from: 'input', to: 'g' }];
    const events = [1000, 30000].flatMap((f) => [{ frame: f, kind: 'midi' as const, node: 'keys', data: [0x90, 60, 100] }, { frame: f + 500, kind: 'midi' as const, node: 'keys', data: [0x80, 60, 0] }]);
    const [l] = await renderRack(d, { sampleRate: SR, processors, input: [one, one], events });
    expect([l![999], l![1000], l![1000 + 12000], l![29999], l![30000]]).toEqual([0, 0, expect.closeTo(0.5, 4), 1, 0]);
  });
  test('an envelope follower on the input restarts the curve on each hit; a signal hovering at the threshold fires once', async () => {
    const hits = new Float32Array(48000);
    for (const at of [2000, 26000]) for (let i = 0; i < 200; i++) hits[at + i] = 0.9;
    // the left channel a constant 1 through the gain, the right channel's hits (channel 1 alone, on both of its inputs) into the follower
    const d = shaped({ nodes: [{ id: 'f', kind: 'processor', processor: 'modulators/envelope_follower', params: { attack: 0, release: 0.01 } }],
      audio: [{ from: 'input', to: 'g' }, { from: 'input', channel: 1, to: 'f' }], triggers: [{ from: 'f', to: 'c', threshold: 0.5 }] });
    const [l] = await renderRack(d, { sampleRate: SR, processors, input: [new Float32Array(48000).fill(1), hits] });
    // idle at 0 until the first hit, ramping from it, back to 0 at the second (within the follower's attack and a 64-frame step)
    const rises = (from: number) => [...l!.keys()].find((i) => i >= from && l![i]! > 0)!;
    expect(l![1990]).toBe(0);
    expect(rises(0) - 2000).toBeGreaterThanOrEqual(0);
    expect(rises(0) - 2000).toBeLessThan(64);
    const low = [...l!.keys()].filter((i) => i > 25000 && i < 26100).reduce((m, i) => Math.min(m, l![i]!), 1);
    expect([l![25900]! > 0.95, low < 0.01]).toEqual([true, true]);
  });
  test('a signal hovering at the threshold fires once: it never falls below the rearm level', async () => {
    // a 2 kHz wobble from 0.49 to 0.51: it first reaches 0.5 a quarter of a millisecond in, then stays above 0.25
    const wobble: Curve = { format: 'defuss-curve', version: 1, domain: 'unipolar', rate: { hz: 2000 }, points: [{ id: 'a', x: 0, y: 0.49, segment: 'hold' }, { id: 'b', x: 0.5, y: 0.51, segment: 'hold' }] };
    const d = shaped({ nodes: [{ id: 'w', kind: 'curve', curve: wobble, sync: 'free' }], audio: [{ from: 'input', to: 'g' }], triggers: [{ from: 'w', to: 'c' }] });
    const one = new Float32Array(9600).fill(1), [l] = await renderRack(d, { sampleRate: SR, processors, input: [one, one] });
    const drops = [...l!.keys()].filter((i) => i > 0 && l![i]! < l![i - 1]! - 0.001);
    // the fire restarts the ramp from its idle 0, so no drop shows; a second fire would drop it
    expect([l![12], l![100]! > 0, drops]).toEqual([0, true, []]);
  });
  test('only a free or one-shot curve takes a trigger cable, and its rearm level is at most its threshold', async () => {
    const base = shaped({ nodes: [{ id: 'keys', kind: 'midi' }], triggers: [{ from: 'keys', to: 'c' }] });
    const project: RackDoc = { ...base, nodes: base.nodes.map((n): RackNode => (n.kind === 'curve' ? { ...n, sync: 'project' } : n)) };
    await expect(renderRack(project, { sampleRate: SR, processors, frames: 10 })).rejects.toThrow('not a free or one-shot curve');
    await expect(renderRack(shaped({ nodes: [{ id: 'keys', kind: 'midi' }], triggers: [{ from: 'keys', to: 'c', threshold: 0.2, rearm: 0.5 }] }), { sampleRate: SR, processors, frames: 10 })).rejects.toThrow('rearm');
  });
});
