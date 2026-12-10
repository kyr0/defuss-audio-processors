import { describe, expect, test } from 'bun:test';
import { MidiControl } from '../../src/midi/control.ts';

const on = (note: number, velocity = 100, channel = 0) => [0x90 | channel, note, velocity];
const off = (note: number, channel = 0) => [0x80 | channel, note, 0];
const values = (m: MidiControl) => Array.from(m.values, (v) => Math.round(v * 127 * 1000) / 1000);

describe('MIDI as control signals (plan 01 A8)', () => {
  test('gate, note and velocity follow the newest held note; note-offs fall back to the newest still held', () => {
    const m = new MidiControl();
    m.message(on(60, 100));
    m.message(on(64, 50));
    expect(values(m).slice(0, 3)).toEqual([127, 64, 50]);
    m.message(off(64));
    expect(values(m).slice(0, 3)).toEqual([127, 60, 100]);
    m.message(off(60));
    expect(values(m).slice(0, 3)).toEqual([0, 60, 100]); // the note and velocity hold at the release
  });

  test('simultaneous and repeated note-ons: a note held twice needs two note-offs; velocity 0 is a note-off', () => {
    const m = new MidiControl();
    m.message(on(60));
    m.message(on(60, 90));
    m.message(off(60));
    expect(m.values[0]).toBe(1);
    m.message([0x90, 60, 0]);
    expect(m.values[0]).toBe(0);
  });

  test('the filter drops other channels, notes and velocities outside its ranges, and their note-offs', () => {
    const m = new MidiControl({ channel: 2, notes: [36, 48], velocities: [20, 127] });
    expect(m.message(on(40, 100, 3))).toBe(false); // channel
    expect(m.message(on(50, 100, 2))).toBe(false); // above the range
    expect(m.message(on(40, 10, 2))).toBe(false); // too soft
    expect(m.values[0]).toBe(0);
    m.message(on(40, 100, 2));
    m.message(off(50, 2)); // a note that never passed
    expect(values(m).slice(0, 3)).toEqual([127, 40, 100]);
    expect(() => new MidiControl({ notes: [60, 50] })).toThrow('notes');
    expect(() => new MidiControl({ channel: 16 })).toThrow('channel');
  });

  test('stuck notes: CC 123, CC 120 and release end every note; the controller is kept', () => {
    const m = new MidiControl({ cc: 1 });
    m.message([0xb0, 1, 64]);
    for (const end of [() => m.message([0xb0, 123, 0]), () => m.message([0xb0, 120, 0]), () => m.release()]) {
      m.message(on(60));
      m.message(on(62));
      end();
      expect(m.values[0]).toBe(0);
      expect(m.values[3]).toBe(Math.fround(64 / 127));
    }
  });

  test('pitch bend moves the note by up to 2 semitones on its channel', () => {
    const m = new MidiControl();
    m.message(on(60));
    m.message([0xe0, 0x7f, 0x7f]); // full up
    expect(m.values[1]).toBeCloseTo((60 + 2 * 8191 / 8192) / 127, 6);
    m.message([0xe1, 0, 0]); // another channel's bend leaves this note alone
    expect(m.values[1]).toBeCloseTo((60 + 2 * 8191 / 8192) / 127, 6);
  });
});
