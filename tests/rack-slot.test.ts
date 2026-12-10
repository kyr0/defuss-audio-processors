/** Replacing a playing rack (plans/01-existing-processors-20261210-bfd26955.md A3: "compare-and-swap a complete valid
 * replacement while sound continues"): RackSlot prepares the new rack one engine per block, swaps it in on a frame
 * with a crossfade, keeps the clock, and refuses a replacement of a revision it no longer plays. */
import { describe, expect, test } from 'bun:test';
import { TempoMap } from '../src/clock.ts';
import { frequencyShifter } from '../src/effects/frequency_shifter.ts';
import { pitchShifter } from '../src/effects/pitch_shifter.ts';
import { sine } from '../src/producers/sine.ts';
import { compileRack, PreparedRack, RackSlot, renderRack, type RackDoc, type RackEvent, type ReplaceResult } from '../src/rack.ts';

const SR = 48000, BLOCK = 128;
const processors = { 'effects/pitch_shifter': pitchShifter, 'effects/frequency_shifter': frequencyShifter, 'producers/sine': sine };
const options = { sampleRate: SR, processors, maxBlockFrames: BLOCK };
const unit = { min: 0, max: 1, scale: { kind: 'linear' as const } };
const noise = (n: number, seed: number) => {
  let s = seed;
  return Float32Array.from({ length: n }, () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648) * 2 - 1);
};
const gain = (g: number): RackDoc => ({ nodes: [{ id: 'g', kind: 'gain', gain: g, glide: 0 }], audio: [{ from: 'input', to: 'g' }, { from: 'g', to: 'output' }] });
/** A DC input of 1 through a gain the project-synced curve moves: the output is the curve on the clock. */
const curved = (id: string): RackDoc => ({
  nodes: [
    { id: 'c', kind: 'curve', curve: { format: 'defuss-curve', version: 1, domain: 'unipolar', rate: { beats: 1 }, points: [{ id: 'a', x: 0, y: 0, segment: 'line' }, { id: 'b', x: 0.5, y: 1, segment: 'line' }, { id: 'z', x: 1, y: 0, segment: 'hold' }] } },
    { id, kind: 'gain', gain: 0, glide: 0 },
  ],
  audio: [{ from: 'input', to: id }, { from: id, to: 'output' }],
  mod: [{ from: 'c', to: id, param: 'gain', amount: 1, range: unit }],
});

/** Plays `slot` over `input` in blocks of BLOCK; `at[k]` runs before the block starting at frame k. */
function play(slot: RackSlot, input: Float32Array[], at: Record<number, () => void> = {}): Float32Array[] {
  const n = input[0]!.length, out = [new Float32Array(n), new Float32Array(n)];
  const block = [new Float32Array(BLOCK), new Float32Array(BLOCK)];
  for (let f = 0; f < n; f += BLOCK) {
    at[f]?.();
    const k = Math.min(BLOCK, n - f);
    slot.processInto(input.map((x) => x.subarray(f, f + k)), block, k);
    for (let c = 0; c < 2; c++) out[c]!.set(block[c]!.subarray(0, k), f);
  }
  return out;
}
const slotOf = async (doc: RackDoc, events: RackEvent[] = []) => {
  const rack = await PreparedRack.prepare(doc, options);
  expect(rack.enqueue(events)).toBe(true);
  return new RackSlot(rack);
};
const smooth = (u: number) => u * u * (3 - 2 * u);

describe('rack slot: the swap (plan 01 A3)', () => {
  test('plays the old rack up to the frame, crossfades along a smoothstep over the fade, then the new rack alone', async () => {
    const x = noise(4096, 1), slot = await slotOf(gain(0.5)), plan = await compileRack(gain(-1), options);
    const replies: ReplaceResult[] = [];
    const [y] = play(slot, [x, x], { 0: () => slot.replace(plan, { revision: 0, frame: 1000, fade: 0.005 }, (r) => replies.push(r)) });
    expect(replies).toEqual([{ ok: true, revision: 1, frame: 1000 }]);
    for (let i = 0; i < 1000; i++) expect(y![i]).toBe(Math.fround(0.5 * x[i]!));
    for (let k = 0; k < 240; k++) {
      const s = smooth((k + 1) / 240), i = 1000 + k;
      expect(y![i]).toBe(Math.fround((1 - s) * Math.fround(0.5 * x[i]!) + s * -x[i]!));
    }
    for (let i = 1240; i < 4096; i++) expect(y![i]).toBe(-x[i]!);
  });

  test('fade 0 switches on the frame', async () => {
    const x = noise(2048, 2), slot = await slotOf(gain(0.5)), plan = await compileRack(gain(-1), options);
    const [y] = play(slot, [x, x], { 0: () => slot.replace(plan, { revision: 0, frame: 700, fade: 0 }, () => {}) });
    expect([y![699], y![700]]).toEqual([Math.fround(0.5 * x[699]!), -x[700]!]);
  });

  test('the clock goes on: a replacement that sounds the same continues sample for sample through the swap', async () => {
    const one = new Float32Array(24000).fill(1), events: RackEvent[] = [{ frame: 0, kind: 'play' }];
    const reference = await renderRack(curved('a'), { ...options, input: [one, one], events });
    const slot = await slotOf(curved('a'), events), plan = await compileRack(curved('b'), options);
    const out = play(slot, [one, one], { 4096: () => slot.replace(plan, { revision: 0, frame: 9001, fade: 0 }, () => {}) });
    expect(out[0]!.every((v, i) => v === reference[0]![i])).toBe(true);
    expect(out[0]![9001]).not.toBe(0); // the curve is mid-cycle there
  });

  test('a replacement with a tempo map changes the tempo on its frame as a tempo command would; without one the tempo stays', async () => {
    const one = new Float32Array(30000).fill(1), slow: RackDoc = { ...curved('b'), tempo: [{ beat: 0, bpm: 60 }] };
    const commanded = await renderRack(curved('a'), { ...options, input: [one, one], events: [{ frame: 0, kind: 'play' }, { frame: 9001, kind: 'tempo', tempo: new TempoMap([{ beat: 0, bpm: 60 }]) }] });
    const slot = await slotOf(curved('a'), [{ frame: 0, kind: 'play' }]), plan = await compileRack(slow, options);
    const [y] = play(slot, [one, one], { 4096: () => slot.replace(plan, { revision: 0, frame: 9001, fade: 0, tempo: slow.tempo }, () => {}) });
    expect(y!.every((v, i) => v === commanded[0]![i])).toBe(true);
    // a later replacement without tempo keeps 60 BPM
    const kept = await slotOf(curved('a'), [{ frame: 0, kind: 'play' }, { frame: 9001, kind: 'tempo', tempo: new TempoMap([{ beat: 0, bpm: 60 }]) }]), same = await compileRack(curved('b'), options);
    const [z] = play(kept, [one, one], { 12288: () => kept.replace(same, { revision: 0, frame: 15000, fade: 0 }, () => {}) });
    expect(z!.every((v, i) => v === commanded[0]![i])).toBe(true);
  });
});

describe('rack slot: preparation and compare-and-swap (plan 01 A3)', () => {
  test('the new rack is prepared one engine per block, and swaps in at the first block after it is ready', async () => {
    const doc: RackDoc = {
      nodes: [{ id: 'p', kind: 'processor', processor: 'effects/pitch_shifter' }, { id: 's', kind: 'processor', processor: 'producers/sine' }],
      audio: [{ from: 'input', to: 'p' }, { from: 'p', to: 'output' }, { from: 's', to: 'output' }],
    };
    const x = noise(1024, 3), slot = await slotOf(gain(0.5)), plan = await compileRack(doc, options), replies: [number, ReplaceResult][] = [];
    let block = 0;
    const [y] = play(slot, [x, x], {
      0: () => slot.replace(plan, { revision: 0, fade: 0 }, (r) => replies.push([block, r])),
      128: () => block++, 256: () => block++, 384: () => block++,
    });
    // two engines: built during blocks 0 and 1, so the reply comes after block 1 and the swap is on frame 256
    expect(replies).toEqual([[1, { ok: true, revision: 1, frame: 256 }]]);
    for (let i = 0; i < 256; i++) expect(y![i]).toBe(Math.fround(0.5 * x[i]!));
    expect(y!.subarray(256).some((v, i) => v !== Math.fround(0.5 * x[256 + i]!))).toBe(true);
  });

  test('a stale revision, or a second replacement while one is prepared, is refused and the sound stays', async () => {
    const x = noise(1024, 4), slot = await slotOf(gain(0.5)), plan = await compileRack(gain(-1), options), replies: ReplaceResult[] = [];
    const [y] = play(slot, [x, x], {
      0: () => {
        slot.replace(plan, { revision: 3 }, (r) => replies.push(r));
        slot.replace(plan, { revision: 0, frame: 600, fade: 0 }, (r) => replies.push(r));
        slot.replace(plan, { revision: 0 }, (r) => replies.push(r));
      },
      256: () => slot.replace(plan, { revision: 0 }, (r) => replies.push(r)),
    });
    expect(replies).toEqual([{ ok: false, revision: 0 }, { ok: false, revision: 0 }, { ok: true, revision: 1, frame: 600 }, { ok: false, revision: 1 }]);
    expect([y![599], y![600]]).toEqual([Math.fround(0.5 * x[599]!), -x[600]!]);
  });

  test('a replacement whose events do not fit it is refused whole: revision and sound stay', async () => {
    const x = noise(1024, 5), slot = await slotOf(gain(0.5)), plan = await compileRack(gain(-1), options), replies: ReplaceResult[] = [];
    const [y] = play(slot, [x, x], { 0: () => slot.replace(plan, { revision: 0, events: [{ frame: 0, kind: 'base', node: 'nope', param: 'gain', value: 1 }] }, (r) => replies.push(r)) });
    expect(replies).toEqual([{ ok: false, revision: 0, error: 'rack: event for no node nope' }]);
    expect(y!.every((v, i) => v === Math.fround(0.5 * x[i]!))).toBe(true);
    expect(slot.revision).toBe(0);
  });

  test('a plan for another sample rate or block size is refused', async () => {
    const slot = await slotOf(gain(0.5)), replies: ReplaceResult[] = [];
    slot.replace(await compileRack(gain(1), { ...options, sampleRate: 44100 }), { revision: 0 }, (r) => replies.push(r));
    slot.replace(await compileRack(gain(1), { ...options, maxBlockFrames: 256 }), { revision: 0 }, (r) => replies.push(r));
    expect(replies.map((r) => r.ok)).toEqual([false, false]);
    expect(replies[0]).toMatchObject({ error: 'rack: a replacement needs sample rate 48000 and blocks of 128 frames' });
  });

  test('a replacement after a waiting one swaps in after its fade; events then go to the newest rack', async () => {
    const x = noise(2048, 6), slot = await slotOf(gain(0.5)), replies: ReplaceResult[] = [];
    const minus = await compileRack(gain(-1), options), quarter = await compileRack(gain(0.25), options);
    const [y] = play(slot, [x, x], {
      0: () => slot.replace(minus, { revision: 0, frame: 1000, fade: 0.005 }, (r) => replies.push(r)),
      128: () => slot.replace(quarter, { revision: 1, frame: 1100, fade: 0 }, (r) => {
        replies.push(r);
        expect(slot.enqueue([{ frame: 1500, kind: 'base', node: 'g', param: 'gain', value: 2 }])).toBe(true);
      }),
    });
    expect(replies).toEqual([{ ok: true, revision: 1, frame: 1000 }, { ok: true, revision: 2, frame: 1240 }]);
    expect([y![1239], y![1240], y![1499], y![1500]]).toEqual([-x[1239]!, Math.fround(0.25 * x[1240]!), Math.fround(0.25 * x[1499]!), Math.fround(2 * x[1500]!)]);
    expect(slot.playing).toBe(2);
  });
});

describe('rack slot: sound (plan 01 A3)', () => {
  const swapScore = async (fade: number | undefined) => {
    const x = Float32Array.from({ length: 48000 }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 220 * i) / SR)), J = 24055;
    const slot = await slotOf({ nodes: [], audio: [{ from: 'input', to: 'output' }] });
    const plan = await compileRack({ nodes: [{ id: 'f', kind: 'processor', processor: 'effects/frequency_shifter', params: { shift: 220 } }], audio: [{ from: 'input', to: 'f' }, { from: 'f', to: 'output' }] }, options);
    const [y] = play(slot, [x, x], { 20480: () => slot.replace(plan, { revision: 0, frame: J, ...(fade === undefined ? {} : { fade }) }, () => {}) });
    const d2 = (n: number) => Math.abs(y![n]! - 2 * y![n - 1]! + y![n - 2]!);
    let steady = 0, jump = 0;
    for (const [a, b] of [[20000, 24000], [36000, 40000]] as const) for (let n = a; n < b; n++) steady = Math.max(steady, d2(n));
    for (let n = J; n < J + 960 + 64; n++) jump = Math.max(jump, d2(n));
    return jump / steady;
  };
  test('swapping a 220 Hz tone for its 440 Hz shift does not click with the default fade (tests/click.ts measure: below 3)', async () => {
    expect(await swapScore(undefined)).toBeLessThan(3); // 20 ms; 5 ms scored 3.91 (src/rack.ts REPLACE_FADE)
    expect(await swapScore(0)).toBeGreaterThan(3);
  });

  test('meters read the rack playing', async () => {
    const x = noise(1024, 7), slot = await slotOf(gain(0.5)), plan = await compileRack(curved('b'), options);
    play(slot, [x, x], { 0: () => slot.replace(plan, { revision: 0, frame: 128, fade: 0 }, () => {}) });
    expect(Object.keys(slot.meters())).toEqual(['input', 'c', 'b', 'output']);
  });
});
