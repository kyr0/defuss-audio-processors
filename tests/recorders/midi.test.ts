import { expect, test } from 'bun:test';
import { MidiStore } from '../../src/recorders/midi.ts';

// requested 2026-12-09 (plans/2026-12-09_17-05_recorders.md D3): every message kept 1:1, notes parsed only to draw them
test('messages are kept byte for byte in time order, SysEx and pitch bend included; an overdub merges in', () => {
  const store = new MidiStore();
  const on = Uint8Array.of(0x90, 60, 100), bend = Uint8Array.of(0xe0, 0x00, 0x48), sysex = Uint8Array.of(0xf0, 0x7e, 0x7f, 0x09, 0x01, 0xf7), off = Uint8Array.of(0x80, 60, 0);
  store.add(0, on);
  store.add(0.5, bend);
  store.add(1, off);
  store.add(0.25, sysex);
  store.add(0.5, Uint8Array.of(0xb0, 64, 127));
  expect(store.messages.map((m) => [m.time, [...m.data]])).toEqual([[0, [0x90, 60, 100]], [0.25, [0xf0, 0x7e, 0x7f, 0x09, 0x01, 0xf7]], [0.5, [0xe0, 0x00, 0x48]], [0.5, [0xb0, 64, 127]], [1, [0x80, 60, 0]]]);
  expect(store.messages[0]!.data).toBe(on);
  expect(store.duration).toBe(1);
  store.extend(4);
  expect(store.duration).toBe(4);
  expect(store.between(0.25, 1).length).toBe(3);
  store.clear();
  expect([store.messages.length, store.duration]).toEqual([0, 0]);
});

test('notes pair per channel and key; a note-on at velocity 0 ends one; an open note ends at the store\'s end', () => {
  const store = new MidiStore();
  store.add(0, Uint8Array.of(0x90, 60, 90));
  store.add(0.1, Uint8Array.of(0x91, 60, 70));
  store.add(0.5, Uint8Array.of(0x90, 60, 0));
  store.add(0.6, Uint8Array.of(0x90, 64, 80));
  store.add(0.7, Uint8Array.of(0x81, 60, 0));
  store.extend(2);
  expect(store.notes()).toEqual([
    { note: 60, channel: 0, velocity: 90, start: 0, end: 0.5 },
    { note: 60, channel: 1, velocity: 70, start: 0.1, end: 0.7 },
    { note: 64, channel: 0, velocity: 80, start: 0.6, end: 2 },
  ]);
});
