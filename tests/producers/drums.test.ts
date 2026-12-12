// The drum machines from the defuss-drum-machine package (src/producers/dm909.ts, dm808.ts) as this package's
// processors: their MIDI maps play them through this package's runtime, a hit lands on its frame, and a reset event
// silences what sounds. The package's own tests cover its engines.
import { describe, expect, test } from 'bun:test';
import { dm808 } from '../../src/producers/dm808.ts';
import { dm909 } from '../../src/producers/dm909.ts';
import { SR } from '../dsp.ts';

const peak = (x: Float32Array, from = 0, to = x.length) => x.subarray(from, to).reduce((m, v) => Math.max(m, Math.abs(v)), 0);

describe('the drum machines', () => {
  for (const [p, note, param] of [[dm909, 38, 'snare'], [dm808, 64, 'lt']] as const)
    test(`${p.spec.name}: a General MIDI note's changes strike on their frame`, async () => {
      // the 808's low conga note sets its selector, then strikes the low tom
      const changes = p.spec.midi!([0x99, note, 100]);
      expect(changes.at(-1)).toEqual({ param, value: 100 });
      const [left] = await p.render({ sampleRate: SR, frames: SR / 2, events: changes.map((c) => ({ frame: 4800, ...c })) });
      expect(peak(left!, 0, 4800)).toBeLessThan(1e-3);
      expect(peak(left!, 4800, 4800 + SR / 10)).toBeGreaterThan(0.02);
    });

  test('the 808 conga is another sound than its low tom: the selector the note sets reaches the board', async () => {
    const hit = (note: number) => dm808.render({ sampleRate: SR, frames: SR / 4, events: dm808.spec.midi!([0x99, note, 100]).map((c) => ({ frame: 0, ...c })) });
    const [[conga], [tom]] = await Promise.all([hit(64), hit(43)]);
    let diff = 0;
    for (let i = 0; i < conga!.length; i++) diff = Math.max(diff, Math.abs(conga![i]! - tom![i]!));
    expect(diff).toBeGreaterThan(0.01);
  });

  test('a reset event silences what sounds', async () => {
    for (const [p, param] of [[dm909, 'kick'], [dm808, 'bd']] as const) {
      const [left] = await p.render({ sampleRate: SR, frames: 9600, events: [{ frame: 0, param, value: 110 }, { frame: 4800, reset: true }] });
      // observed 2026-12-12: 0.075 (909) and 0.036 (808) before the reset, below 4e-6 from 64 frames after it
      expect(peak(left!, 4700, 4800)).toBeGreaterThan(0.01);
      expect(peak(left!, 4864)).toBeLessThan(1e-4);
    }
  });
});
