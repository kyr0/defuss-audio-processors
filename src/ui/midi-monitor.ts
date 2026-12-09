/** What a MIDI transformer does, as its view shows it (plans/2026-12-09_22-58_midi-producers-transformer.md): the
 * last 4 s as a piano roll, the input's notes in grey under the output's, newest at the right, and counters an app or
 * a test can read (data-midi-in, data-midi-out: note-ons heard and sent; data-midi-last: the last message sent, in
 * words; data-midi-recent: the last 32 messages sent, each as its status in hex, its two data bytes and its delay
 * behind its input in ms, "90.60.96+0"). The roll's rows follow the notes heard.
 * VERIFIED: e2e/docs.ts reads the counters of the transformer's card and of a patch's transformer node. */
import type { TimedMidi } from '../midi/transform.ts';
import { MidiStore } from '../recorders/midi.ts';
import { describeMidi } from './patch/midi.ts';
import { rollChart, rowsFor } from './recorders/charts.ts';

/** Seconds the roll shows, and the store's length before it drops what lies beyond it. */
const SHOWN = 4, KEEP = 2000, RECENT = 32;

export class MidiMonitor {
  private readonly heardIn = new MidiStore();
  private readonly sent = new MidiStore();
  private notesIn = 0;
  private notesOut = 0;
  private low = 60;
  private high = 72;
  private readonly recent: string[] = [];

  constructor(private readonly root: HTMLElement) {}

  /** One message heard (time in ms on performance.now's clock) and what went out for it. */
  heard(input: TimedMidi, output: readonly TimedMidi[]): void {
    const isOn = (d: Uint8Array) => (d[0]! & 0xf0) === 0x90 && d.length > 2 && d[2]! > 0;
    this.heardIn.add(input.time / 1000, input.data);
    if (isOn(input.data)) { this.notesIn++; this.low = Math.min(this.low, input.data[1]!); this.high = Math.max(this.high, input.data[1]!); }
    for (const m of output) {
      this.recent.push(`${m.data[0]!.toString(16)}.${m.data[1] ?? ''}.${m.data[2] ?? ''}+${Math.round(m.time - input.time)}`);
      this.sent.add(m.time / 1000, m.data);
      if (isOn(m.data)) { this.notesOut++; this.low = Math.min(this.low, m.data[1]!); this.high = Math.max(this.high, m.data[1]!); }
    }
    const last = output.at(-1);
    this.root.dataset.midiIn = String(this.notesIn);
    this.root.dataset.midiOut = String(this.notesOut);
    if (last) this.root.dataset.midiLast = describeMidi(last.data);
    this.recent.splice(0, this.recent.length - RECENT);
    this.root.dataset.midiRecent = this.recent.join(' ');
  }

  /** Draws the last 4 s; called on every screen frame. */
  tick(): void {
    const canvas = this.root.querySelector<HTMLCanvasElement>('[data-midi-roll] canvas');
    if (!canvas?.isConnected) return;
    const now = performance.now() / 1000;
    for (const store of [this.heardIn, this.sent]) {
      if (store.messages.length > KEEP) {
        const kept = store.between(now - SHOWN, Infinity);
        store.clear();
        for (const m of kept) store.add(m.time, m.data);
      }
      store.extend(now);
    }
    const width = Math.max(1, canvas.clientWidth - 34), height = Math.max(1, canvas.clientHeight);
    const rowHeight = Math.max(4, Math.min(12, height / (this.high - this.low + 5)));
    rollChart(canvas, this.sent.notes(), { start: now - SHOWN, perPx: SHOWN / width }, rowsFor(this.low, this.high, height, rowHeight), { ghost: this.heardIn.notes() });
  }
}
