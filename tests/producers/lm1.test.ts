// The LM-1 multisound player from the defuss-music-workstation package (src/producers/lm1.ts) as this package's producer:
// a collection made from a .dmw pack plays through this package's runtime, its MIDI map's notes land on their frame at
// their pitch, and the capacity is sized to the collection. The package's own tests cover its engine.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readPack } from 'defuss-music-workstation';
import { lm1Sounds } from 'defuss-music-workstation/dap';
import { lm1, lm1Collection } from '../../src/producers/lm1.ts';
import { SR } from '../dsp.ts';

const bytes = Uint8Array.from(readFileSync(join(import.meta.dir, '../../node_modules/defuss-music-workstation/assets/libre.dmw'))).buffer;
const sample = lm1Collection(bytes, SR);
// Libre Studio's multisound 99, a sine, so the pitch reads cleanly
const SINE = lm1Sounds(readPack(bytes)).findIndex((s) => s.key === '99');
const peak = (x: Float32Array, from = 0, to = x.length) => x.subarray(from, to).reduce((m, v) => Math.max(m, Math.abs(v)), 0);
const midi = (...messages: [number, number[]][]) => messages.flatMap(([frame, data]) => lm1.spec.midi!(data).map((c) => ({ frame, ...c })));
/** Frequency from the rising zero crossings of a stretch, interpolated between samples. */
function frequency(x: Float32Array, from: number, to: number): number {
  const t: number[] = [];
  for (let i = from + 1; i < to; i++) if (x[i - 1]! < 0 && x[i]! >= 0) t.push(i - 1 + x[i - 1]! / (x[i - 1]! - x[i]!));
  return ((t.length - 1) * SR) / (t.at(-1)! - t[0]!);
}

describe('the LM-1', () => {
  test('a MIDI note plays the multisound a program change picked, from its frame, at its pitch', async () => {
    expect(SINE).toBeGreaterThanOrEqual(0);
    const [left] = await lm1.render({ sampleRate: SR, frames: SR / 2, sample, events: midi([0, [0xc0, SINE]], [4800, [0x90, 69, 100]]) });
    expect(peak(left!, 0, 4800)).toBe(0);
    expect(peak(left!, 4800, SR / 2)).toBeGreaterThan(0.1);
    expect(Math.abs(frequency(left!, 9600, 21600) - 440)).toBeLessThan(0.5);
  });

  test('the capacity is the collection\'s unless given; a smaller one is refused', async () => {
    await expect(lm1.render({ sampleRate: SR, frames: 256, sample, capacity: (sample.channels[0]!.length / SR) * 0.99 })).rejects.toThrow(/capacity/);
  });

  test('without a collection it plays nothing; bytes that are not a pack are refused', async () => {
    const [left] = await lm1.render({ sampleRate: SR, frames: SR / 4, events: midi([0, [0x90, 60, 100]]) });
    expect(peak(left!)).toBe(0);
    expect(() => lm1Collection(new ArrayBuffer(16))).toThrow(/DMW1/);
  });
});
