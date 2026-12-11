/** Shaper facades (plans/01-existing-processors-20261210-bfd26955.md A4): volume, width and filter movement as racks. */
import { describe, expect, test } from 'bun:test';
import { CROSSOVER } from '../src/bands.ts';
import type { Curve } from '../src/curve.ts';
import { linkwitzRileyFilter } from '../src/filters/linkwitz_riley_filter.ts';
import { trapezoidalSvf } from '../src/filters/trapezoidal_svf.ts';
import { envelopeFollower } from '../src/modulators/envelope_follower.ts';
import { renderRack, type RackDoc } from '../src/rack.ts';
import { filterMovementRack, volumeShaperRack, widthShaperRack } from '../src/shapers.ts';

const SR = 48000;
const processors = { [CROSSOVER]: linkwitzRileyFilter, 'modulators/envelope_follower': envelopeFollower, 'filters/trapezoidal_svf': trapezoidalSvf };
const noise = (n: number, seed: number) => { let s = seed; return Float32Array.from({ length: n }, () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32 - 0.5) * 0.5); };
const sine = (n: number, hz: number, level = 0.5) => Float32Array.from({ length: n }, (_, i) => level * Math.sin((2 * Math.PI * hz * i) / SR));
const rms = (x: Float32Array, from = 0, to = x.length) => Math.sqrt(x.subarray(from, to).reduce((a, v) => a + v * v, 0) / (to - from));
const db = (a: number, b: number) => 20 * Math.log10(a / b);
const held = (y: number, domain: 'unipolar' | 'bipolar' = 'unipolar'): Curve => ({ format: 'defuss-curve', version: 1, domain, rate: { hz: 1 }, points: [{ id: 'a', x: 0, y, segment: 'hold' }] });
/** A duck: 0 at the cycle's start, back to 1 by its middle. */
/** The transport plays from frame 0 (a project curve holds while it is stopped). */
const play = [{ frame: 0, kind: 'play' as const }];
const duck: Curve = { format: 'defuss-curve', version: 1, domain: 'unipolar', rate: { beats: 1 }, points: [{ id: 'a', x: 0, y: 0, segment: 'line' }, { id: 'b', x: 0.5, y: 1, segment: 'hold' }] };

describe('volumeShaperRack', () => {
  test('depth 0 copies the input bit for bit', async () => {
    const x = [noise(9600, 1), noise(9600, 2)], y = await renderRack(volumeShaperRack({ curve: duck, depth: 0 }), { sampleRate: SR, processors, input: x });
    expect(y.every((c, k) => c.every((v, i) => v === x[k]![i]))).toBe(true);
  });
  test('the gain is 1 - depth + depth x curve; a floor of -12 dB is the gain at the curve\'s 0', async () => {
    const one = new Float32Array(48000).fill(1);
    const [half] = await renderRack(volumeShaperRack({ curve: duck, depth: 0.5 }), { sampleRate: SR, processors, input: [one, one], events: play });
    // 120 BPM: a beat is 24000 frames; the curve is 0 at the beat and rises to 1 by half a beat
    expect([half![0], half![6000], half![12000], half![24000]]).toEqual([0.5, expect.closeTo(0.75, 4), 1, 0.5]);
    const [floor] = await renderRack(volumeShaperRack({ curve: duck, floorDb: -12 }), { sampleRate: SR, processors, input: [one, one], events: play });
    expect(floor![0]).toBeCloseTo(10 ** (-12 / 20), 6);
    expect(() => volumeShaperRack({ curve: duck, depth: 0.5, floorDb: -6 })).toThrow('not both');
    expect(() => volumeShaperRack({ curve: { ...duck, stereoPhase: 0.25 } })).toThrow('stereo phase');
  });
  test('retriggered by the input, the duck restarts on each kick, wherever the beat is: each kick comes through at under a tenth of its level', async () => {
    const kicks = new Float32Array(96000), at = [5000, 41000, 70000];
    for (const k of at) for (let i = 0; i < 480; i++) kicks[k + i] = 0.8 * Math.sin((2 * Math.PI * 60 * i) / SR);
    const through = async (doc: RackDoc) => {
      const [l] = await renderRack(doc, { sampleRate: SR, processors, input: [kicks, kicks], events: play });
      return at.map((k) => rms(l!, k, k + 480) / rms(kicks, k, k + 480));
    };
    const retriggered = await through(volumeShaperRack({ curve: duck, retrigger: { from: 'input', thresholdDb: -24 } }));
    expect(retriggered.every((r) => r < 0.1)).toBe(true);
    // on the project clock the second kick lands 0.71 into a beat, where the duck is back at full volume
    const clocked = await through(volumeShaperRack({ curve: duck }));
    expect(clocked[1]).toBeGreaterThan(0.99);
  });
  test('retriggered by MIDI, on each note-on; a project curve cannot be retriggered', async () => {
    const one = new Float32Array(48000).fill(1), doc = volumeShaperRack({ curve: duck, retrigger: { from: 'midi' } });
    const [l] = await renderRack(doc, { sampleRate: SR, processors, input: [one, one], events: [{ frame: 30000, kind: 'midi', node: 'keys', data: [0x90, 36, 100] }] });
    expect([l![29999], l![30000], l![30000 + 6000]]).toEqual([0, 0, expect.closeTo(0.5, 4)]);
    expect(() => volumeShaperRack({ curve: duck, sync: 'project', retrigger: { from: 'midi' } })).toThrow('free or one-shot');
  });
  test('three bands at depth 0 give the crossovers\' allpasses; ducking the low band leaves a 6 kHz tone alone and ducks 60 Hz', async () => {
    const bands = (depth: [number, number, number]) => volumeShaperRack({ curve: held(0), bands: { crossovers: [200, 2000], depth } });
    const reference: RackDoc = {
      nodes: [{ id: 'a', kind: 'processor', processor: CROSSOVER, params: { cutoff: 200 } }, { id: 'b', kind: 'processor', processor: CROSSOVER, params: { cutoff: 2000 } }],
      audio: [{ from: 'input', to: 'a' }, { from: 'a', to: 'b' }, { from: 'a', channel: 2, to: 'b' }, { from: 'b', to: 'output' }, { from: 'b', channel: 2, to: 'output' }],
    };
    const x = [noise(24000, 5), noise(24000, 6)], [a, b] = await Promise.all([renderRack(bands([0, 0, 0]), { sampleRate: SR, processors, input: x }), renderRack(reference, { sampleRate: SR, processors, input: x })]);
    expect(a[0]!.reduce((m, v, i) => Math.max(m, Math.abs(v - b[0]![i]!)), 0)).toBeLessThan(2e-6);
    const level = async (hz: number) => { const t = sine(24000, hz), [y] = await renderRack(bands([1, 0, 0]), { sampleRate: SR, processors, input: [t, t] }); return db(rms(y!, 12000), rms(t, 12000)); };
    expect(await level(6000)).toBeGreaterThan(-0.01);
    // what remains of 60 Hz comes through the mid band: 1.7 octaves below its 200 Hz crossover at 24 dB per octave
    expect(await level(60)).toBeLessThan(-40);
  });
});

describe('widthShaperRack', () => {
  test('a range of [1, 1] copies the input bit for bit', async () => {
    const x = [noise(4800, 7), noise(4800, 8)], y = await renderRack(widthShaperRack({ curve: duck, range: [1, 1] }), { sampleRate: SR, processors, input: x });
    expect(y.every((c, k) => c.every((v, i) => v === x[k]![i]))).toBe(true);
  });
  test('mono bass: the low band at width 0 removes a 60 Hz side signal and keeps a 6 kHz one', async () => {
    const doc = widthShaperRack({ curve: held(0), bands: { crossovers: [150, 2000], ranges: [[0, 0], [1, 1], [1, 1]] } });
    const side = async (hz: number) => { const t = sine(24000, hz), [l] = await renderRack(doc, { sampleRate: SR, processors, input: [t, t.map((v) => -v)] }); return db(rms(l!, 12000), rms(t, 12000)); };
    // the mid band's high-pass at 150 Hz lets 60 Hz through at 24 dB per octave, 1.3 octaves down
    expect(await side(60)).toBeLessThan(-30);
    expect(await side(6000)).toBeGreaterThan(-0.01);
  });
});

describe('filterMovementRack', () => {
  const tone = sine(24000, 1000);
  const direct = async (cutoff: number) => {
    const [y] = await trapezoidalSvf.render({ sampleRate: SR, input: [tone, tone], params: { mode: 0, cutoff } });
    return rms(y!, 12000);
  };
  const moved = async (s: number, o: { signed?: boolean; domain?: 'unipolar' | 'bipolar' } = {}) => {
    const [y] = await renderRack(filterMovementRack({ cutoff: 200, octaves: 4, curve: held(s, o.domain), ...(o.signed ? { signed: true } : {}), params: { mode: 0 } }), { sampleRate: SR, processors, input: [tone, tone] });
    return rms(y!, 12000);
  };
  test('a held source puts the cutoff at 200 x 2^(4 s): at 0 the 200 Hz filter, at 1 the 3200 Hz one, within 0.01 dB of the filter set there', async () => {
    expect(Math.abs(db(await moved(0), await direct(200)))).toBeLessThan(0.01);
    expect(Math.abs(db(await moved(1), await direct(3200)))).toBeLessThan(0.01);
    expect(Math.abs(db(await moved(0.5), await direct(800)))).toBeLessThan(0.01);
  });
  test('signed and bipolar sources move it down too: -1 is 12.5 Hz, held at the lower limit of 20 Hz', async () => {
    expect(Math.abs(db(await moved(0, { signed: true }), await direct(20)))).toBeLessThan(0.01);
    expect(Math.abs(db(await moved(-0.25, { domain: 'bipolar' }), await direct(100)))).toBeLessThan(0.01);
  });
  test('as an auto-wah the follower opens the filter with the input\'s level', async () => {
    const doc = filterMovementRack({ cutoff: 300, octaves: 4, follower: { attack: 0.001, release: 0.05, lowDb: -48 }, params: { mode: 0 } });
    const loud = sine(24000, 2000, 0.9), quiet = sine(24000, 2000, 0.9 / 64);
    const [a] = await renderRack(doc, { sampleRate: SR, processors, input: [loud, loud] }), [b] = await renderRack(doc, { sampleRate: SR, processors, input: [quiet, quiet] });
    // the loud tone passes more of itself: the filter stands higher above 300 Hz
    expect(db(rms(a!, 12000), rms(loud, 12000)) - db(rms(b!, 12000), rms(quiet, 12000))).toBeGreaterThan(10);
  });
  test('more octaves than the limits hold, a cutoff outside them, or no source are refused', () => {
    expect(() => filterMovementRack({ cutoff: 200, octaves: 12, curve: held(0) })).toThrow('octaves within the limits');
    expect(() => filterMovementRack({ cutoff: 10, octaves: 1, curve: held(0) })).toThrow('limits');
    expect(() => filterMovementRack({ cutoff: 200, octaves: 1 })).toThrow('a curve or a follower');
  });
});
