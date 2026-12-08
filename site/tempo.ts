/** One tempo for the whole page (plans/2026-12-06_17-57_sound-controls-speed.md, P4c): the Tempo knob in the bottom
 * bar, and every card with a `bpm` parameter (step_gate, stutter, the two LFOs) follows it; moving a card's
 * bpm knob moves the page's tempo, so the next card opened plays at it too. Before, each card kept its own tempo, so a
 * step gate at 128 BPM ran against the 100 BPM groove. The default is the groove's 100 BPM (scripts/docs-audio.ts).
 *
 * Beats: a card's time parameters listed in BEATS (tape_stop's stop and start times) get a picker of note lengths;
 * a length sets the knob to that many beats at the page's tempo and follows the tempo, and moving the knob by hand
 * sets the picker back to free seconds. VERIFIED: e2e/docs.ts opens the step gate at 100 BPM, moves the page to 140 and
 * finds the step gate and then the stutter at 140 (2026-12-06). */
import { BEATS } from 'defuss-audio-processors/ui/beats';
import { shadcn } from './card.ts';

export const DEFAULT_BPM = 100;
let bpm = DEFAULT_BPM;
const listeners = new Set<(bpm: number) => void>();

export const tempo = {
  get: (): number => bpm,
  /** Sets the page's tempo; listeners hear only a change, so a knob that echoes the value back ends the round. */
  set(v: number): void {
    const next = Math.round(Math.min(240, Math.max(40, v)));
    if (next === bpm || !Number.isFinite(next)) return;
    bpm = next;
    for (const f of listeners) f(bpm); // a listener that deletes itself does not disturb the iteration of a Set
  },
  /** Calls `f` on every change until it returns false (a card that left the page). */
  follow(f: (bpm: number) => boolean | void): void {
    const g = (v: number) => { if (f(v) === false) listeners.delete(g); };
    listeners.add(g);
  },
};

/** The bottom bar's Tempo knob: sets the page's tempo and shows it when a card changes it. */
export function bindTempoKnob(knob: Element): void {
  knob.addEventListener('knob-change', (e) => tempo.set((e as CustomEvent).detail.value));
  tempo.follow((v) => { if (Number(knob.querySelector('input')?.value) !== v) shadcn().knob.value(knob, v); });
}

/** Binds a card to the page's tempo: its bpm knob starts at it and follows it, and its beat pickers convert note
 * lengths to seconds. `set` moves a card knob (and through it the module). */
export function bindCardTempo(el: HTMLElement, module: string, set: (name: string, v: number) => void): void {
  const alive = () => el.isConnected;
  const bpmInput = el.querySelector<HTMLInputElement>('[data-param="bpm"]');
  if (bpmInput) {
    set('bpm', tempo.get());
    bpmInput.closest('.knob')?.addEventListener('knob-change', (e) => tempo.set((e as CustomEvent).detail.value));
    tempo.follow((v) => { if (!alive()) return false; set('bpm', v); });
  }
  for (const name of BEATS[module] ?? []) {
    const picker = el.querySelector<HTMLSelectElement>(`[data-beats="${name}"]`), knob = el.querySelector(`[data-param="${name}"]`)?.closest('.knob');
    if (!picker || !knob) continue;
    let writing = false;
    const apply = () => {
      if (!picker.value) return;
      writing = true;
      set(name, (Number(picker.value) * 60) / tempo.get());
      writing = false;
    };
    picker.addEventListener('change', apply);
    knob.addEventListener('knob-change', () => { if (!writing) picker.value = ''; });
    tempo.follow(() => { if (!alive()) return false; apply(); });
  }
}
