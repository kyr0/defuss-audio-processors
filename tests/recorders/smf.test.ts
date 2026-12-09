import { expect, test } from 'bun:test';
import type { MidiMessage } from '../../src/recorders/midi.ts';
import { readSmf, writeSmf } from '../../src/recorders/smf.ts';

// requested 2026-12-09 (plans/2026-12-09_17-05_recorders.md R6, D3): a MIDI file of the store, and one read back 1:1
const m = (time: number, ...data: number[]): MidiMessage => ({ time, data: Uint8Array.of(...data) });
const plain = (list: MidiMessage[]) => list.map((x) => [x.time, [...x.data]]);

test('a written file reads back the same messages and length: channel messages, SysEx and other system messages', () => {
  const messages = [m(0, 0x90, 60, 100), m(0.25, 0xf0, 0x43, 0x10, 0x4c, 0xf7), m(0.5, 0xe3, 0x00, 0x48), m(0.5, 0xc2, 5), m(1.125, 0xf8), m(1.5, 0x80, 60, 0), m(1.5, 0xd0, 30)];
  const bytes = writeSmf(messages, 3);
  expect(String.fromCharCode(...bytes.subarray(0, 4))).toBe('MThd');
  const back = readSmf(bytes);
  expect(plain(back.messages)).toEqual(plain(messages));
  expect(back.duration).toBe(3);
});

test('a format 1 file: tempo changes in its first track, running status and a SysEx in its second', () => {
  const vlq = (n: number) => (n < 128 ? [n] : [0x80 | (n >> 7), n & 0x7f]);
  const chunk = (tag: string, body: number[]) => [...tag].map((c) => c.charCodeAt(0)).concat([body.length >>> 24, (body.length >> 16) & 255, (body.length >> 8) & 255, body.length & 255], body);
  // 96 ticks a quarter; 120 BPM, then 240 BPM from tick 96
  const tempo = [0, 0xff, 0x51, 3, 0x07, 0xa1, 0x20, ...vlq(96), 0xff, 0x51, 3, 0x03, 0xd0, 0x90, 0, 0xff, 0x2f, 0];
  const notes = [0, 0x90, 60, 100, ...vlq(48), 64, 90, ...vlq(48), 0xf0, 3, 0x7d, 0x01, 0xf7, ...vlq(96), 0x80, 60, 0, 0, 64, 0, 0, 0xff, 0x2f, 0];
  const bytes = Uint8Array.from([...chunk('MThd', [0, 1, 0, 2, 0, 96]), ...chunk('MTrk', tempo), ...chunk('MTrk', notes)]);
  const { messages, duration } = readSmf(bytes);
  expect(plain(messages)).toEqual([[0, [0x90, 60, 100]], [0.25, [0x90, 64, 90]], [0.5, [0xf0, 0x7d, 0x01, 0xf7]], [0.75, [0x80, 60, 0]], [0.75, [0x80, 64, 0]]]);
  expect(duration).toBe(0.75);
});

test('a file that is not MIDI is refused', () => {
  expect(() => readSmf(new TextEncoder().encode('RIFF....WAVE'))).toThrow('not a Standard MIDI File');
});
