/** The factory stamps of plan 01 A4 (plans/02 "Factory stamps"): Trance Pump and Acid Movement, rendered through a
 * rack against what the plan asks to hear or measure. */
import { describe, expect, test } from 'bun:test';
import { ladderFilter } from '../src/filters/ladder_filter.ts';
import { renderRack, type RackEvent } from '../src/rack.ts';
import { acidMovement, stamps, trancePump } from '../src/stamps.ts';

const SR = 48000, BEAT = SR / 2; // 120 BPM, the rack's default tempo
const db = (x: number) => 20 * Math.log10(x);

describe('stamps', () => {
  test('each has a stable id, a version and the processors it names', () => {
    expect(Object.keys(stamps)).toEqual(['trance-pump', 'acid-movement']);
    for (const s of Object.values(stamps)) {
      expect(s.version).toBe(1);
      const named = s.rack.nodes.flatMap((n) => (n.kind === 'processor' ? [n.processor] : []));
      expect([...s.processors].sort()).toEqual([...new Set(named)].sort());
    }
  });
});

describe('stamp: Trance Pump (plan 01 A4)', () => {
  /** The pump's gain: a DC input of 1 through the stamp, the transport playing from frame 0. */
  const gain = (frames: number, events: RackEvent[] = []) => {
    const one = new Float32Array(frames).fill(1);
    return renderRack(trancePump.rack, { sampleRate: SR, processors: {}, input: [one, one], events: [{ frame: 0, kind: 'play' }, ...events] }).then(([y]) => y!);
  };
  test('near -15 dB on every beat, below -12 dB through the first 30 ms (the kick\'s attack), back to unity by 70% of the beat', async () => {
    const y = await gain(4 * BEAT);
    for (let b = 0; b < 4; b++) {
      const at = b * BEAT;
      expect(Math.abs(db(y[at]!) + 15)).toBeLessThan(0.01);
      expect(db(y[at + 0.03 * SR]!)).toBeLessThan(-12);
      expect(y[at + Math.round(0.7 * BEAT)]).toBe(1);
      expect(y.subarray(at + Math.round(0.7 * BEAT), at + BEAT).every((v) => v === 1)).toBe(true);
    }
  });
  test('after a seek every recovery lands on the same beat: the gain is the playhead\'s', async () => {
    const seekAt = 30000, to = 2.375; // mid-beat to the middle of beat 3
    const y = await gain(4 * BEAT, [{ frame: seekAt, kind: 'seek', beat: to }]), straight = await gain(6 * BEAT);
    const from = Math.round(to * BEAT); // where beat 2.375 falls without the seek
    for (let k = 0; k < 2 * BEAT; k++) expect(Math.abs(y[seekAt + k]! - straight[from + k]!)).toBeLessThan(1e-6);
  });
});

describe('stamp: Acid Movement (plan 01 A4)', () => {
  const STEP = BEAT / 4;
  /** A 55 Hz saw through the stamp, the transport playing; `events` added. */
  const acid = async (events: RackEvent[] = []) => {
    const x = Float32Array.from({ length: 4 * BEAT }, (_, i) => 0.5 * (2 * ((55 * i / SR) % 1) - 1));
    const [y] = await renderRack(acidMovement.rack, { sampleRate: SR, processors: { 'filters/ladder_filter': ladderFilter }, input: [x, x], events: [{ frame: 0, kind: 'play' }, ...events] });
    return y!;
  };
  /** Energy above 1 kHz in [a, b), dB: four one-pole highpasses at 1 kHz (24 dB per octave; one let the 55 Hz
   * fundamental through, so cutoffs of 300 and 1700 Hz read only 4.4 dB apart, against 32.7 dB with four). */
  const high = (y: Float32Array, a: number, b: number) => {
    const k = 1 - Math.exp((-2 * Math.PI * 1000) / SR), lp = [0, 0, 0, 0];
    let e = 0;
    for (let i = a - 2400; i < b; i++) {
      let v = y[i]!;
      for (let s = 0; s < 4; s++) v -= lp[s]! += k * (v - lp[s]!);
      if (i >= a) e += v * v;
    }
    return 10 * Math.log10(e / (b - a) + 1e-20);
  };
  /** Brightest 20 to 40 ms after the hit (the ladder's cutoff smoothing), closed in the step's last 25 ms. */
  const open = (y: Float32Array, at: number) => high(y, at + 960, at + 1920), closed = (y: Float32Array, at: number) => high(y, at + STEP - 1200, at + STEP);
  test('the cutoff moves: each 16th opens the filter by more than 10 dB above 1 kHz and it closes again before the next', async () => {
    const y = await acid();
    for (let s = 4; s < 16; s++) expect(open(y, s * STEP) - closed(y, s * STEP)).toBeGreaterThan(10);
  });
  test('the motion rides on the base: a base an octave up raises the closed sound and keeps the opening', async () => {
    const y = await acid(), up = await acid([{ frame: 0, kind: 'base', node: 'filter', param: 'cutoff', value: 600 }]);
    for (let s = 4; s < 16; s++) {
      expect(closed(up, s * STEP) - closed(y, s * STEP)).toBeGreaterThan(10);
      expect(open(up, s * STEP) - closed(up, s * STEP)).toBeGreaterThan(3);
    }
  });
});
