// The stereo imager's stereo field view (site/stereo-field.ts), requested 2026-12-06.
import { describe, expect, test } from 'bun:test';
import { BINS, field } from '../../site/stereo-field.ts';

const N = 4096, sine = Float32Array.from({ length: N }, (_, i) => Math.sin(i / 7));
const used = (h: Float32Array) => [...h].map((v, i) => (v > 0 ? i : -1)).filter((i) => i >= 0);

describe('stereo field', () => {
  test('mono sits at the centre, left-only and right-only a quarter in from the ends, out of phase at the ends', () => {
    expect(used(field(sine, sine))).toEqual([(BINS - 1) / 2]);
    expect(used(field(sine, new Float32Array(N)))).toEqual([(BINS - 1) / 4]);
    expect(used(field(new Float32Array(N), sine))).toEqual([(3 * (BINS - 1)) / 4]);
    expect(used(field(sine, sine.map((v) => -v)))).toEqual([0, BINS - 1]);
  });

  test('silence draws nothing', () => {
    expect(used(field(new Float32Array(N), new Float32Array(N)))).toEqual([]);
  });
});
