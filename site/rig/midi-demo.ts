/** The rig's own MIDI sources (plans/2026-12-09_17-05_recorders.md P3), each a two-second pattern looped and sent with
 * its times 0.2 s ahead, as a device would send them: the phrase, C4 E4 G4 C5 with a sustain pedal, a pitch bend up
 * and back and a SysEx identity request, which carries every kind of message a recorder keeps 1:1; and the beat, a bar
 * of General MIDI drums on channel 10 at 120 BPM for the drum machines. They need no device and no MIDI permission, so
 * the page and its e2e have MIDI on any machine.
 * VERIFIED: e2e/docs.ts plays the phrase through a MIDI input node and the beat on the drum machines' cards. */
import type { MidiListener } from 'defuss-audio-processors/ui/patch/midi';

export const DEMO_MIDI = 'demo:phrase';
export const DEMO_BEAT = 'demo:beat';

/** The phrase: [seconds into it, bytes]. */
const PHRASE: [number, number[]][] = [
  [0, [0xb0, 64, 127]],
  ...[60, 64, 67, 72].flatMap((n, k): [number, number[]][] => [[k * 0.4, [0x90, n, 96]], [k * 0.4 + 0.35, [0x80, n, 0]]]),
  [1.6, [0xe0, 0x00, 0x60]],
  [1.8, [0xe0, 0x00, 0x40]],
  [1.9, [0xb0, 64, 0]],
  [1.95, [0xf0, 0x7e, 0x7f, 0x06, 0x01, 0xf7]],
];
/** The beat in sixteenths of 0.125 s: [step, note, velocity]; the kicks from velocity 101 up, so the 808 accents them. */
const HITS: [number, number, number][] = [
  ...[0, 4, 8, 12].map((k): [number, number, number] => [k, 36, 110]),
  [4, 38, 96], [12, 38, 96], [12, 39, 84],
  ...[2, 6, 10].map((k): [number, number, number] => [k, 42, 80]),
  [14, 46, 80], [7, 47, 76], [15, 50, 88],
];
const BEAT: [number, number[]][] = HITS.flatMap(([k, n, v]): [number, number[]][] => [[k * 0.125, [0x99, n, v]], [k * 0.125 + 0.06, [0x89, n, 0]]])
  .sort((a, b) => a[0] - b[0]);
const PATTERNS: Readonly<Record<string, [number, number[]][]>> = { [DEMO_MIDI]: PHRASE, [DEMO_BEAT]: BEAT };
const LENGTH = 2, AHEAD = 200;

/** The demo sources, as a MIDI input picker lists them. */
export const DEMO_SOURCES: readonly { value: string; label: string }[] = [{ value: DEMO_MIDI, label: 'Demo phrase' }, { value: DEMO_BEAT, label: 'Demo beat' }];
/** Whether a picker's value is one of the demo sources. */
export const isDemoMidi = (value: string): boolean => value in PATTERNS;

/** Demo source `source`'s messages in its first `seconds`, looped: [seconds, bytes], as an offline render plays them. */
export function demoMessages(source: string, seconds: number): [number, number[]][] {
  const pattern = PATTERNS[source] ?? PHRASE, out: [number, number[]][] = [];
  for (let start = 0; start < seconds; start += LENGTH) for (const [at, bytes] of pattern) if (start + at < seconds) out.push([start + at, bytes]);
  return out;
}

/** Sends demo source `source`'s pattern (the phrase by default) to `listener` until stopped. */
export function demoMidi(listener: MidiListener, source = DEMO_MIDI): { stop(): void } {
  const pattern = PATTERNS[source] ?? PHRASE, start = performance.now() + 50;
  let next = 0;
  const timer = setInterval(() => {
    const until = performance.now() + AHEAD;
    for (;;) {
      const loop = Math.floor(next / pattern.length), [at, bytes] = pattern[next % pattern.length]!, time = start + (loop * LENGTH + at) * 1000;
      if (time > until) break;
      listener(Uint8Array.from(bytes), time);
      next++;
    }
  }, 50);
  return { stop: () => clearInterval(timer) };
}
