// The oscillator cards' pulsed pattern (requested 2026-12-06), rendered through the real saw module: each step sounds
// at the level knob and pitch it names and is silent between steps.
import { describe, expect, test } from 'bun:test';
import { saw } from '../../src/producers/saw.ts';
import { GATE, pulseAt, pulsed, STEP } from '../../site/pulse.ts';

const RATE = 48000;
const rms = (x: Float32Array, from: number, to: number) => {
  let s = 0;
  for (let i = from; i < to; i++) s += x[i]! * x[i]!;
  return 20 * Math.log10(Math.sqrt(s / (to - from)) + 1e-12);
};

describe('pulsed pattern', () => {
  test('events come in time order, an arpeggio up from the note knob, each note held GATE seconds', () => {
    const events = pulsed({ note: 60, level: -12 }, 2, RATE);
    expect(events.every((e, i) => i === 0 || e.frame >= events[i - 1]!.frame)).toBe(true);
    expect(events.filter((e) => e.param === 'note').map((e) => e.value)).toEqual([60, 67, 72, 67, 64, 69, 76, 69]);
    expect(pulseAt({ note: 60, level: -12 }, STEP + GATE / 2).level).toBe(-12);
    expect(pulseAt({ note: 60, level: -12 }, STEP + GATE + 0.01).level).toBe(-120);
    expect(pulseAt({ note: 130, level: -12 }, 6 * STEP).note).toBe(135); // held at the top note
  });

  test('the saw sounds at the level knob during each note and is silent between notes', async () => {
    const seconds = 2, knobs = { note: 57, level: -12 };
    const [y] = await saw.render({ sampleRate: RATE, frames: seconds * RATE, params: { ...knobs, level: -120 }, events: pulsed(knobs, seconds, RATE) });
    const margin = 0.04 * RATE; // past the 48-sample event latency and the 10 ms two-stage level glide (99% in 33 ms)
    for (let k = 0; k < seconds / STEP; k++) {
      const on = Math.round(k * STEP * RATE), off = Math.round((k * STEP + GATE) * RATE), next = Math.round((k + 1) * STEP * RATE);
      const sounding = rms(y!, on + margin, off), silent = rms(y!, off + margin, next);
      // a full-scale saw's RMS is 1/sqrt(3) of its peak, -4.8 dB
      expect(`${k} ${Math.abs(sounding - (-12 - 4.77)) < 0.5} ${silent < -100}`).toBe(`${k} true true`);
    }
  });
});
