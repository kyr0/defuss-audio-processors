/** The oscillator cards' "pattern pulsed" demo (requested 2026-12-06), on by default: an arpeggio up from the note knob,
 * a note every STEP seconds that sounds GATE seconds at the level knob and is silent (-120 dB, the level's floor) until
 * the next; switched off, the card plays a steady tone. Live and offline play the same pattern: offline as the events
 * of pulsed(), live by setting the controls pulseAt() names as time passes (site/processor-card.ts).
 * VERIFIED: tests/site/pulse.test.ts renders the saw through its module with these events. */
import type { ParamEvent } from 'defuss-audio-processors';

/** The cards that get the switch. */
export const OSCILLATORS: ReadonlySet<string> = new Set(['sine', 'saw', 'triangle', 'square']);
export const STEP = 0.25, GATE = 0.15;
/** Semitones above the note knob, one per step: root, fifth, octave, fifth, third, sixth, tenth, sixth. */
const ARPEGGIO = [0, 7, 12, 7, 4, 9, 16, 9];
/** The oscillators' highest note (src/producers/oscillator.ts). */
const TOP = 135;

/** The step, note and level at `t` seconds from the start, for knobs at `note` and `level`. */
export function pulseAt(knobs: { note: number; level: number }, t: number): { step: number; note: number; level: number } {
  const step = Math.floor(t / STEP);
  return { step, note: Math.min(TOP, knobs.note + ARPEGGIO[step % ARPEGGIO.length]!), level: t - step * STEP < GATE ? knobs.level : -120 };
}

/** The pattern over `seconds` at `rate` as events in time order: each step's note and level, then its silence. */
export function pulsed(knobs: { note: number; level: number }, seconds: number, rate: number): ParamEvent[] {
  const events: ParamEvent[] = [];
  for (let k = 0; k * STEP < seconds; k++) {
    const at = pulseAt(knobs, k * STEP), frame = Math.round(k * STEP * rate);
    events.push({ frame, param: 'note', value: at.note }, { frame, param: 'level', value: at.level });
    if (k * STEP + GATE < seconds) events.push({ frame: Math.round((k * STEP + GATE) * rate), param: 'level', value: -120 });
  }
  return events;
}
