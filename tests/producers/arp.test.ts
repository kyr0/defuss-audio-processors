import { describe, expect, test } from 'bun:test';
import { arp, ARP_BEATS, ARP_KEYS, ARP_SCALES, ARP_TYPES } from '../../src/producers/arp.ts';
import { SCALES } from '../../src/midi/transform.ts';
import { same, SR } from '../dsp.ts';

const f = Math.fround;
const M64 = 0xffffffffffffffffn, GOLDEN = 0x9e3779b97f4a7c15n;

/** splitmix64's output for the state z (Steele, Lea and Flood 2014; Vigna's splitmix64.c). */
const mix = (z: bigint) => {
  z = (z + GOLDEN) & M64;
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & M64;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & M64;
  return z ^ (z >> 31n);
};
/** The header's draw d_k from `seed`, and floor(d n / 2^64). */
const draw = (seed: number, k: number) => mix((BigInt(seed) + BigInt(k) * GOLDEN) & M64);
const below = (d: bigint, n: number) => Number((d * BigInt(n)) >> 64n);

/** Each pattern built from its description in words, not from the header's closed forms: the indices of one cycle. */
function cycle(type: string, n: number): number[] {
  const up = Array.from({ length: n }, (_, i) => i), down = [...up].reverse();
  const bounce = (s: number[]) => [...s, ...[...s].reverse().slice(1, -1)]; // up then down, the ends once
  const converge: number[] = [];
  for (let lo = 0, hi = n - 1; lo <= hi; ) { converge.push(lo++); if (lo <= hi) converge.push(hi--); }
  const others = up.slice(0, -1), upper = up.slice(1); // all but the highest, all but the lowest
  if (n === 1) return [0];
  switch (type) {
    case 'up': return up;
    case 'down': return down;
    case 'up down': return bounce(up);
    case 'down up': return bounce(down);
    case 'up down repeat': return [...up, ...down];
    case 'down up repeat': return [...down, ...up];
    case 'converge': return converge;
    case 'diverge': return [...converge].reverse();
    case 'converge diverge': return bounce(converge);
    case 'pinky up': return others.flatMap((i) => [i, n - 1]);
    case 'pinky up down': return bounce(others).flatMap((i) => [i, n - 1]);
    case 'thumb up': return upper.flatMap((i) => [0, i]);
    case 'thumb up down': return bounce(upper).flatMap((i) => [0, i]);
    default: throw new Error(type);
  }
}

/** The value of each step: the sample at each step start, with T whole samples; checks that the step holds it. */
function steps(y: Float32Array, T: number): number[] {
  const out: number[] = [];
  for (let at = 0; at + T <= y.length; at += T) {
    expect(y.subarray(at, at + T).every((v) => v === y[at])).toBe(true);
    out.push(y[at]!);
  }
  return out;
}
/** Samples where the output changes. */
const changes = (y: Float32Array) => { const n: number[] = []; for (let i = 1; i < y.length; i++) if (y[i] !== y[i - 1]) n.push(i); return n; };

// 8 kHz, 120 bpm, 1/16 (division 13): T = 1000 samples per step.
const FAST = { sampleRate: 8000, bpm: 120, T: 1000 };
const play = (params: Record<string, number>, count: number, events: { frame: number; param: string; value: number }[] = []) =>
  arp.render({ sampleRate: FAST.sampleRate, frames: count * FAST.T, params: { bpm: FAST.bpm, ...params }, events }).then(([y]) => steps(y!, FAST.T));

// Requested 2026-12-07: an arp "passed only the range and the type of arpeggiation ... bpm, and it will produce
// therefore one output value from the range given depending on the type of arpeggiation"; the patterns, divisions,
// seed and restart as decided with the human the same day.
describe('arp', () => {
  test('a range of size 1 plays only its value, 3..4 plays 3 and 4, 4..3 plays 4 and 3', async () => {
    for (let type = 0; type < ARP_TYPES.length; type++) expect((await play({ from: 1, to: 1, type }, 12)).every((v) => v === 1)).toBe(true);
    expect(await play({ from: 3, to: 4 }, 6)).toEqual([3, 4, 3, 4, 3, 4]);
    expect(await play({ from: 4, to: 3 }, 4)).toEqual([4, 3, 4, 3]);
    expect(await play({ from: 0, to: 3.5 }, 5)).toEqual([0, 1, 2, 3, 0]); // never past `to`
    expect(await play({ from: -1e6, to: 1e6, step: 1e6 }, 4)).toEqual([-1e6, 0, 1e6, -1e6]);
    // 0.7 and 0.1 are not floats: a thousandth of a step keeps the last value, which equals `to` exactly
    expect(await play({ from: 0, to: 0.7, step: 0.1 }, 9)).toEqual([...Array.from({ length: 8 }, (_, i) => f(i * f(0.1))), 0].map((v, i) => (i === 7 ? f(0.7) : v)));
  });

  test('every pattern plays its documented order for 1 to 6 values, over three cycles', async () => {
    for (let type = 0; type < ARP_TYPES.length - 2; type++)
      for (let n = 1; n <= 6; n++) {
        const one = cycle(ARP_TYPES[type]!, n), count = 3 * one.length;
        const got = await play({ type, from: 10, to: 10 + 2 * (n - 1), step: 2 }, count);
        expect({ type: ARP_TYPES[type], n, got }).toEqual({ type: ARP_TYPES[type], n, got: Array.from({ length: count }, (_, k) => 10 + 2 * one[k % one.length]!) });
      }
  });

  test('the header\'s examples for n = 4', async () => {
    const want: Record<string, string> = {
      'up': '0 1 2 3', 'down': '3 2 1 0', 'up down': '0 1 2 3 2 1', 'down up': '3 2 1 0 1 2', 'up down repeat': '0 1 2 3 3 2 1 0',
      'down up repeat': '3 2 1 0 0 1 2 3', 'converge': '0 3 1 2', 'diverge': '2 1 3 0', 'converge diverge': '0 3 1 2 1 3',
      'pinky up': '0 3 1 3 2 3', 'pinky up down': '0 3 1 3 2 3 1 3', 'thumb up': '0 1 0 2 0 3', 'thumb up down': '0 1 0 2 0 3 0 2',
    };
    for (const [name, seq] of Object.entries(want)) {
      const count = seq.split(' ').length;
      expect({ name, got: (await play({ type: ARP_TYPES.indexOf(name as never) }, count)).join(' ') }).toEqual({ name, got: seq });
    }
  });

  test('random plays floor(d_k n / 2^64) of splitmix64 from the seed; random walk starts there and moves by one', async () => {
    // the model's splitmix64 from the state 0: its first three published outputs
    expect([0n, GOLDEN, 2n * GOLDEN].map((z) => mix(z & M64))).toEqual([0xe220a8397b1dcdafn, 0x6e789e6aa1b965f4n, 0x06c45d188009454fn]);
    for (const seed of [0, 1, 12345, 16777215]) {
      for (const n of [5, 7]) {
        const got = await play({ type: 13, seed, to: n - 1 }, 200);
        expect(got).toEqual(Array.from({ length: 200 }, (_, k) => below(draw(seed, k), n)));
        const walk = await play({ type: 14, seed, to: n - 1 }, 200);
        const model = [below(draw(seed, 0), n)];
        for (let k = 1; k < 200; k++) {
          const i = model[k - 1]!;
          model.push(i === 0 ? 1 : i === n - 1 ? n - 2 : draw(seed, k) >> 63n ? i + 1 : i - 1);
        }
        expect({ seed, n, walk }).toEqual({ seed, n, walk: model });
      }
    }
    // a seed's draws are uniform: 20,000 steps over 5 values, each count within 5 sigma of 4,000
    const counts = [0, 0, 0, 0, 0];
    for (const v of await play({ type: 13, seed: 3, to: 4 }, 20000)) counts[v]!++;
    expect(counts.every((c) => Math.abs(c - 4000) < 5 * Math.sqrt(20000 * 0.2 * 0.8))).toBe(true);
    expect(await play({ type: 14, to: 0 }, 5)).toEqual([0, 0, 0, 0, 0]);
    // 16,000,001 values (every one a float), where the 128-bit product's middle word carries about once in 270 draws:
    // 5,000 steps at 999 bpm in 1/32T, read on each step's first sample
    const n = 16000001, T = ((8000 * 60) / f(999)) * (1 / 12);
    const [y] = await arp.render({ sampleRate: 8000, frames: Math.ceil(5000 * T), params: { type: 13, from: -1e6, to: 1e6, step: 0.125, seed: 42, bpm: 999, division: 17 } });
    const read = Array.from({ length: 5000 }, (_, k) => y![Math.floor(k * T + 0.5)]);
    expect(read).toEqual(Array.from({ length: 5000 }, (_, k) => -1e6 + 0.125 * below(draw(42, k), n)));
  });

  test('every division lasts its beats: step 1 starts on round(fs 60 / bpm x beats)', async () => {
    for (let division = 0; division < ARP_BEATS.length; division++) {
      const T = (SR * 60) / 120 * ARP_BEATS[division]!;
      const [y] = await arp.render({ sampleRate: SR, frames: Math.ceil(2.5 * T), params: { bpm: 120, division, to: 1 } });
      expect({ division, starts: changes(y!) }).toEqual({ division, starts: [Math.round(T), Math.round(2 * T)] });
    }
  });

  test('the grid does not drift: the 10,000th step at 140 bpm in 1/16T starts on round(9999 T)', async () => {
    const sampleRate = 8000, T = ((sampleRate * 60) / f(140)) * (1 / 6); // the header's T, operation for operation
    const frames = Math.floor(10001 * T);
    const [y] = await arp.render({ sampleRate, frames, params: { bpm: 140, division: 15, to: 1 } });
    const starts = changes(y!);
    expect(starts.length).toBe(10000);
    expect(starts.every((n, i) => n === Math.floor((i + 1) * T + 0.5))).toBe(true);
  });

  test('a bpm or division change keeps the grid position', async () => {
    // 128 bpm in 1/16: T = 5625; at 13251, 3624 samples before step 3, 192 bpm (T = 3750) takes 3624 x 3750 / 5625 =
    // 2416 samples more: step 3 starts on 15667, then every 3750
    const [y] = await arp.render({ sampleRate: SR, frames: 24000, params: { to: 1 }, events: [{ frame: 13251, param: 'bpm', value: 192 }] });
    expect(changes(y!)).toEqual([5625, 11250, 15667, 19417, 23167]);
    // 120 bpm: 1/16 is 6000 samples, 1/8 12000; at 15000 (step 2.5) the rest of step 2 takes half of 12000
    const [z] = await arp.render({ sampleRate: SR, frames: 40000, params: { bpm: 120, to: 1 }, events: [{ frame: 15000, param: 'division', value: 10 }] });
    expect(changes(z!)).toEqual([6000, 12000, 21000, 33000]);
  });

  test('range, type and seed apply from the next step; the position continues', async () => {
    const at = (k: number) => ({ frame: k * FAST.T + 500, param: '', value: 0 }); // the middle of step k
    // `from` moves mid-step 1: step 1 holds 1, step 2 plays position 2 of the new range -10..3
    expect(await play({}, 4, [{ ...at(1), param: 'from', value: -10 }])).toEqual([0, 1, -8, -7]);
    // 4 values become 3 or 8 during step 5 (position 1): step 6 plays position 2, not 6 mod n
    expect(await play({}, 9, [{ ...at(5), param: 'to', value: 2 }])).toEqual([0, 1, 2, 3, 0, 1, 2, 0, 1]);
    expect(await play({}, 9, [{ ...at(5), param: 'to', value: 7 }])).toEqual([0, 1, 2, 3, 0, 1, 2, 3, 4]);
    // up to down at step 1: position 2 of down is 1
    expect(await play({}, 4, [{ ...at(1), param: 'type', value: 1 }])).toEqual([0, 1, 1, 0]);
    // random walk continues from the value playing: from 2 it moves to 1 or 3, then by one per step
    const walk = await play({ to: 7 }, 8, [{ ...at(2), param: 'type', value: 14 }]);
    expect(walk.slice(0, 3)).toEqual([0, 1, 2]);
    expect(walk.slice(3).every((v, i) => Math.abs(v - walk[i + 2]!) === 1)).toBe(true);
    // a seed change mid-step 3: step 3 keeps seed 0's draw, step 4 on use seed 9's
    const seeded = await play({ type: 13, to: 99 }, 6, [{ ...at(3), param: 'seed', value: 9 }]);
    expect(seeded).toEqual([0, 1, 2, 3, 4, 5].map((k) => below(draw(k < 4 ? 0 : 9, k), 100)));
  });

  test('a restart event starts step 0 on its sample: the rest equals a fresh render, draws included', async () => {
    for (const type of [10, 13, 14]) {
      const params = { type, to: 9, seed: 5, bpm: 140, division: 15 }, at = 7001;
      const [y] = await arp.render({ sampleRate: SR, frames: 2 * SR, params, events: [{ frame: at, param: 'restart', value: 1 }] });
      const [fresh] = await arp.render({ sampleRate: SR, frames: 2 * SR - at, params });
      const [plain] = await arp.render({ sampleRate: SR, frames: 2 * SR, params });
      expect([same(y!.subarray(at), fresh!), same(y!.subarray(0, at), plain!.subarray(0, at))]).toEqual([true, true]);
    }
  });
});

// Requested 2026-12-13: "the octave and music key and tempo should be choosable in the ARP module", and the arp's steps
// as MIDI notes, for which output 1 marks every step (c/producers/arp.h, the arp module).
describe('arp in a key', () => {
  const key = (name: string) => ARP_KEYS.indexOf(name as (typeof ARP_KEYS)[number]);
  const scale = (name: string) => ARP_SCALES.indexOf(name);
  test('every scale is the MIDI transformer\'s: one octave up from the key plays its steps', async () => {
    for (const [k, s] of SCALES.entries())
      expect(await play({ key: key('E'), scale: k + 1, from: 64, to: 75 }, s.steps.length)).toEqual(s.steps.map((d) => 64 + d));
  });
  test('a scale on a key plays the range as notes of the key; step counts notes of the scale', async () => {
    const major = { key: key('C'), scale: scale('major (Ionian)') };
    expect(await play({ ...major, from: 60, to: 72 }, 9)).toEqual([60, 62, 64, 65, 67, 69, 71, 72, 60]);
    expect(await play({ ...major, from: 60, to: 72, step: 2 }, 5)).toEqual([60, 64, 67, 71, 60]); // C E G B
    expect(await play({ ...major, from: 72, to: 60, step: 2 }, 4)).toEqual([72, 69, 65, 62]); // down from C5
    expect(await play({ key: key('A'), scale: scale('minor (Aeolian)'), from: 57, to: 69 }, 8)).toEqual([57, 59, 60, 62, 64, 65, 67, 69]);
    expect(await play({ key: key('D'), scale: scale('minor pentatonic'), from: 62, to: 74 }, 6)).toEqual([62, 65, 67, 69, 72, 74]);
  });

  test('ends between notes of the scale move into the range; with none between, from\'s note plays', async () => {
    const major = { key: key('C'), scale: scale('major (Ionian)') };
    expect(await play({ ...major, from: 61, to: 70 }, 5)).toEqual([62, 64, 65, 67, 69]);
    expect(await play({ ...major, from: 61.2, to: 61.8 }, 3)).toEqual([62, 62, 62]);
    expect(await play({ ...major, from: 60, to: 72, step: 1.6 }, 4)).toEqual([60, 64, 67, 71]); // step 2
  });

  test('octave adds 12 per octave, with or without a scale', async () => {
    expect(await play({ key: key('C'), scale: scale('major (Ionian)'), from: 60, to: 64, octave: -1 }, 3)).toEqual([48, 50, 52]);
    expect(await play({ from: 48, to: 72, step: 12, octave: 2 }, 3)).toEqual([72, 84, 96]);
  });

  test('key, scale and octave apply from the next step', async () => {
    const at = (k: number, param: string, value: number) => ({ frame: k * FAST.T + 500, param, value });
    // mid-step 1 the key becomes D: 60..72 is C♯4..B4 in D major, and step 2 plays its position 2, E4
    expect(await play({ key: key('C'), scale: scale('major (Ionian)'), from: 60, to: 72 }, 4, [at(1, 'key', key('D'))])).toEqual([60, 62, 64, 66]);
    // the octave from step 2 (62 + 12); C major from step 3: 60..63 holds C4 and D4, and step 3 plays position 1, D4 + 12
    expect(await play({ from: 60, to: 63 }, 4, [at(1, 'octave', 1), at(2, 'scale', scale('major (Ionian)'))])).toEqual([60, 61, 74, 74]);
  });

  test('output 1 marks the first sample of every step, a repeated value and a restart included', async () => {
    const [y, mark] = await arp.render({ sampleRate: FAST.sampleRate, frames: 5 * FAST.T, params: { bpm: FAST.bpm, from: 60, to: 60 },
      events: [{ frame: 2500, param: 'restart', value: 1 }] });
    const marks = [...mark!.keys()].filter((i) => mark![i] === 1);
    expect(marks).toEqual([0, 1000, 2000, 2500, 3500, 4500]);
    expect(mark!.every((v) => v === 0 || v === 1)).toBe(true);
    expect(y!.every((v) => v === 60)).toBe(true);
  });
});
