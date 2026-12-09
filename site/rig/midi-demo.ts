/** The rig's own MIDI source (plans/2026-12-09_17-05_recorders.md P3): a two-second phrase looped, C4 E4 G4 C5 with a
 * sustain pedal, a pitch bend up and back and a SysEx identity request, sent with their times 0.2 s ahead, as a
 * device would send them. It needs no device and no MIDI permission, so the page and its e2e have MIDI on any
 * machine, and it carries every kind of message a recorder keeps 1:1.
 * VERIFIED: e2e/docs.ts plays it through a MIDI input node. */
import type { MidiListener } from 'defuss-audio-processors/ui/patch/midi';

export const DEMO_MIDI = 'demo:phrase';

/** The phrase: [seconds into it, bytes]. */
const PHRASE: [number, number[]][] = [
  [0, [0xb0, 64, 127]],
  ...[60, 64, 67, 72].flatMap((n, k): [number, number[]][] => [[k * 0.4, [0x90, n, 96]], [k * 0.4 + 0.35, [0x80, n, 0]]]),
  [1.6, [0xe0, 0x00, 0x60]],
  [1.8, [0xe0, 0x00, 0x40]],
  [1.9, [0xb0, 64, 0]],
  [1.95, [0xf0, 0x7e, 0x7f, 0x06, 0x01, 0xf7]],
];
const LENGTH = 2, AHEAD = 200;

/** Sends the phrase to `listener` until stopped. */
export function demoMidi(listener: MidiListener): { stop(): void } {
  const start = performance.now() + 50;
  let next = 0;
  const timer = setInterval(() => {
    const until = performance.now() + AHEAD;
    for (;;) {
      const loop = Math.floor(next / PHRASE.length), [at, bytes] = PHRASE[next % PHRASE.length]!, time = start + (loop * LENGTH + at) * 1000;
      if (time > until) break;
      listener(Uint8Array.from(bytes), time);
      next++;
    }
  }, 50);
  return { stop: () => clearInterval(timer) };
}
