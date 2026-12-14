// The arp's steps as MIDI notes (src/midi/arp-notes.ts), from the arp module's own outputs: requested 2026-12-13.
import { describe, expect, test } from 'bun:test';
import { ArpNotes } from '../../src/midi/arp-notes.ts';
import { arp } from '../../src/producers/arp.ts';

// 8 kHz, 120 bpm, 1/16: a step every 1000 samples
const render = (params: Record<string, number>, frames: number) => arp.render({ sampleRate: 8000, frames, params: { bpm: 120, ...params } });
const show = (m: { frame: number; data: Uint8Array }) => `${m.frame}:${[...m.data].join(',')}`;

describe('arp notes', () => {
  test('each step ends the sounding note and starts its own, on the step\'s frame, across blocks', async () => {
    const [value, step] = await render({ from: 60, to: 72, step: 2, scale: 1 }, 4500); // C major: C4 E4 G4 B4
    const notes = new ArpNotes(), out = [];
    for (let at = 0; at < 4500; at += 128) out.push(...notes.block(value!.subarray(at, at + 128), step!.subarray(at, at + 128), at));
    expect(out.map(show)).toEqual(['0:144,60,100', '1000:128,60,0', '1000:144,64,100', '2000:128,64,0', '2000:144,67,100',
      '3000:128,67,0', '3000:144,71,100', '4000:128,71,0', '4000:144,60,100']);
    expect([...notes.stop()!]).toEqual([128, 60, 0]);
    expect(notes.stop()).toBeNull();
  });

  test('a repeated value strikes again; a value outside 0 to 127 rests; values round to the nearest note', async () => {
    const notes = new ArpNotes(), mark = Float32Array.of(1, 0, 1, 1, 1, 0);
    const out = notes.block(Float32Array.of(64.4, 64.4, 64.4, 200, 59.6, 59.6), mark, 10);
    expect(out.map(show)).toEqual(['10:144,64,100', '12:128,64,0', '12:144,64,100', '13:128,64,0', '14:144,60,100']);
  });
});
