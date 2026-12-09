import { expect, test } from 'bun:test';
import { MidiTransformer, quantize, SCALES, TUNING, type TimedMidi } from '../../src/midi/transform.ts';

// requested 2026-12-09 (plans/2026-12-09_22-58_midi-producers-transformer.md R2, D2, D3)
const on = (note: number, velocity = 100, channel = 0) => Uint8Array.of(0x90 | channel, note, velocity);
const off = (note: number, channel = 0) => Uint8Array.of(0x80 | channel, note, 0);
const plain = (out: TimedMidi[]) => out.map((m) => [m.time, ...m.data]);
const steps = (name: string) => SCALES.find((s) => s.name === name)!.steps;
/** Mode k of a scale: its steps from its k-th degree, as semitones above that degree. */
const mode = (scale: readonly number[], k: number) => scale.map((_, i) => (scale[(i + k) % scale.length]! - scale[k]! + 12) % 12);

test('the advanced scales are the modes and variants their names say', () => {
  const major = steps('major (Ionian)');
  ['major (Ionian)', 'Dorian', 'Phrygian', 'Lydian', 'Mixolydian', 'minor (Aeolian)', 'Locrian'].forEach((name, k) => expect(steps(name)).toEqual(mode(major, k)));
  expect(steps('Phrygian dominant')).toEqual(mode(steps('harmonic minor'), 4));
  expect(steps('Lydian dominant')).toEqual(mode(steps('melodic minor'), 3));
  expect(steps('altered')).toEqual(mode(steps('melodic minor'), 6));
  expect(steps('Hungarian minor')).toEqual(mode(steps('double harmonic major'), 3));
  expect(steps('harmonic minor')).toEqual([...steps('minor (Aeolian)').slice(0, 6), 11]);
  expect(steps('melodic minor')).toEqual([...steps('major (Ionian)').slice(0, 2), 3, ...steps('major (Ionian)').slice(3)]);
  expect(steps('minor pentatonic')).toEqual(mode(steps('major pentatonic'), 4));
  expect(steps('blues')).toEqual([0, 3, 5, 6, 7, 10]);
  expect(steps('whole tone')).toEqual([0, 2, 4, 6, 8, 10]);
  expect(steps('diminished (half-whole)')).toEqual(mode(steps('diminished (whole-half)'), 7));
  expect(new Set(SCALES.map((s) => s.name)).size).toBe(20);
});

test("Can't Go Wrong: every note lands on the nearest note of the scale in the key, a tie down, within 0 to 127", () => {
  for (let scale = 0; scale < SCALES.length; scale++)
    for (let key = 0; key < 12; key++) {
      const inScale = (n: number) => SCALES[scale]!.steps.includes(((n - key) % 12 + 12) % 12);
      for (let note = 0; note < 128; note++) {
        const q = quantize(note, key, scale);
        expect(inScale(q)).toBe(true);
        let nearest = -1;
        for (let n = 0; n < 128; n++) if (inScale(n) && (nearest < 0 || Math.abs(n - note) < Math.abs(nearest - note))) nearest = n;
        expect(q).toBe(nearest);
      }
    }
  expect([61, 63, 66, 68, 70].map((n) => quantize(n, 0, 0))).toEqual([60, 62, 65, 67, 69]);
  expect(quantize(127, 0, 0)).toBe(127);
  expect(quantize(127, 1, 0)).toBe(126);
  // C is B♯ in C♯ major; in D major it goes up to C♯, as nothing lies below 0
  expect(quantize(0, 1, 0)).toBe(0);
  expect(quantize(0, 2, 0)).toBe(1);
});

test("Can't Go Wrong: a note-off uses its note-on's mapping, even after the key changed; an unknown note-off passes", () => {
  const t = new MidiTransformer();
  expect(plain(t.process(on(61), 10, { algorithm: 0, key: 0, scale: 0 }))).toEqual([[10, 0x90, 60, 100]]);
  expect(plain(t.process(off(61), 20, { algorithm: 0, key: 7, scale: 1 }))).toEqual([[20, 0x80, 60, 0]]);
  expect(plain(t.process(off(61), 30, { algorithm: 0 }))).toEqual([[30, 0x80, 61, 0]]);
  // a note-on of velocity 0 is the note's off, in its own form
  t.process(on(66, 90, 3), 40, { algorithm: 0, key: 0, scale: 0 });
  expect(plain(t.process(on(66, 0, 3), 50, { algorithm: 0 }))).toEqual([[50, 0x93, 65, 0]]);
});

test('Note Repeater: n more copies a delay apart, each as long as the note, the delay taken at the note-on', () => {
  const t = new MidiTransformer();
  expect(plain(t.process(on(64, 80), 1000, { algorithm: 1, repeats: 3, delay: 100 }))).toEqual([[1000, 0x90, 64, 80], [1100, 0x90, 64, 80], [1200, 0x90, 64, 80], [1300, 0x90, 64, 80]]);
  expect(plain(t.process(off(64), 1050, { algorithm: 1, repeats: 1, delay: 500 }))).toEqual([[1050, 0x80, 64, 0], [1150, 0x80, 64, 0], [1250, 0x80, 64, 0], [1350, 0x80, 64, 0]]);
  expect(plain(t.process(on(64), 0, { algorithm: 1, repeats: 0, delay: 100 }))).toEqual([[0, 0x90, 64, 100]]);
});

test('Microtuner: the pitch class knob detunes by a pitch bend before the note-on; a plain note resets it', () => {
  const t = new MidiTransformer(), tuning = { algorithm: 2, ...Object.fromEntries(TUNING.map((n) => [n, 0])), tuneE: -14, tuneB: 100 };
  // -14 cents of ±200 cents: 8192 - 14 * 8192 / 200 = 7618.56
  expect(plain(t.process(on(64), 5, tuning))).toEqual([[5, 0xe0, 7619 & 0x7f, 7619 >> 7], [5, 0x90, 64, 100]]);
  // the wheel moves while E sounds: its bend passes with E's offset
  expect(plain(t.process(Uint8Array.of(0xe0, 0, 0x50), 6, tuning))).toEqual([[6, 0xe0, (10240 - 573) & 0x7f, (10240 - 573) >> 7]]);
  expect(plain(t.process(off(64), 7, tuning))).toEqual([[7, 0x80, 64, 0]]);
  // C has no detune: the bend goes back to the wheel's
  expect(plain(t.process(on(60), 8, tuning))).toEqual([[8, 0xe0, 0, 0x50], [8, 0x90, 60, 100]]);
  expect(plain(t.process(on(62), 9, tuning))).toEqual([[9, 0x90, 62, 100]]);
  // B, +100 cents on a full wheel, clamps at the top
  t.process(Uint8Array.of(0xe0, 0x7f, 0x7f), 10, tuning);
  expect(plain(t.process(on(71), 10, tuning))).toEqual([[10, 0xe0, 0x7f, 0x7f], [10, 0x90, 71, 100]]);
});

test('Humanizer, random: delays in 0 to timing, velocities within ±range and 1 to 127, detunes within ±range; a note keeps its length; a seed repeats', () => {
  const s = { algorithm: 3, mode: 0, timing: 30, velocity: 20, detune: 50 };
  const run = (seed: number) => {
    const t = new MidiTransformer(seed), notes: number[][] = [];
    for (let k = 0; k < 500; k++) {
      const start = k * 100, out = t.process(on(60, 120), start, s), end = t.process(off(60), start + 40, s);
      const bend = out[0]!, note = out[1]!, cents = (((bend.data[2]! << 7) | bend.data[1]!) - 8192) * 200 / 8192;
      expect(bend.data[0]).toBe(0xe0);
      expect(note.time - start).toBeGreaterThanOrEqual(0);
      expect(note.time - start).toBeLessThanOrEqual(30);
      expect(bend.time).toBe(note.time);
      expect(end[0]!.time - note.time).toBe(40);
      expect(note.data[2]!).toBeGreaterThanOrEqual(100);
      expect(note.data[2]!).toBeLessThanOrEqual(127);
      expect(Math.abs(cents)).toBeLessThanOrEqual(50.02);
      notes.push([note.time - start, note.data[2]!, cents]);
    }
    return notes;
  };
  const a = run(7);
  expect(run(7)).toEqual(a);
  expect(run(8)).not.toEqual(a);
  // the draws spread over their ranges
  expect(Math.max(...a.map((n) => n[0]!)) - Math.min(...a.map((n) => n[0]!))).toBeGreaterThan(25);
  expect(a.some((n) => n[1] === 127)).toBe(true);
});

test('Humanizer, params: the knobs as they stand, the velocity clamped to 1', () => {
  const t = new MidiTransformer(), s = { algorithm: 3, mode: 1, timing: 12, velocity: -64, detune: 25 };
  expect(plain(t.process(on(60, 50), 100, s))).toEqual([[112, 0xe0, 9216 & 0x7f, 9216 >> 7], [112, 0x90, 60, 1]]);
  expect(plain(t.process(off(60), 200, { ...s, timing: 0 }))).toEqual([[212, 0x80, 60, 0]]);
});

test('every other message passes unchanged at its time', () => {
  const t = new MidiTransformer();
  for (const data of [Uint8Array.of(0xb0, 64, 127), Uint8Array.of(0xc0, 5), Uint8Array.of(0xf0, 0x7e, 0x7f, 0x06, 0x01, 0xf7), Uint8Array.of(0xd0, 40), Uint8Array.of(0xe0, 0, 0x40)])
    for (const algorithm of [0, 1, 2, 3]) {
      const out = t.process(data, 42, { algorithm, repeats: 2, delay: 10 });
      expect(out.length).toBe(1);
      expect(out[0]!.data).toBe(data);
      expect(out[0]!.time).toBe(42);
    }
});
