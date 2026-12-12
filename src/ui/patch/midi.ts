/** A patch's MIDI devices (plans/2026-12-09_17-05_recorders.md R11): the choices of the MIDI input and output nodes,
 * the device a choice opens, and the messages as the patch passes them: raw bytes with a time in milliseconds on
 * `performance.now()`'s clock, Web MIDI's own, so a message goes from a device to a cable to another device unchanged.
 * Access asks for SysEx too, because a recorder keeps every message it receives (D3); the browser asks the user once,
 * when a MIDI node first lists or opens a device, never on page load.
 * VERIFIED: e2e/docs.ts plays the app's demo source through a MIDI input node into a MIDI output node; a device
 * itself is the machine's, and the probe in the plan listed this machine's through Playwright's Chromium. */
import type { Live } from '../../live.ts';
import type { ProcessorSpec } from '../../spec.ts';
import { voiceFrame, type MidiVoice, type VoiceEvent } from '../../midi/voice.ts';

/** A MIDI message for a listener: raw bytes and a time in ms (performance.now's clock; 0 means now). */
export type MidiListener = (data: Uint8Array, time: number) => void;

/** One entry of a MIDI node's select: its value ("none", "midi-in:<id>", "midi-out:<id>" or an app's own) and label. */
export interface MidiChoice {
  value: string;
  label: string;
}

export const NO_MIDI = 'none';
const IN = 'midi-in:', OUT = 'midi-out:';

let access: Promise<MIDIAccess | null> | null = null;

/** Web MIDI with SysEx, asked for once; null where the browser has no Web MIDI or the user refuses it. */
export function midiAccess(): Promise<MIDIAccess | null> {
  access ??= navigator.requestMIDIAccess ? navigator.requestMIDIAccess({ sysex: true }).catch(() => null) : Promise.resolve(null);
  return access;
}

/** Whether a choice names a device rather than an app's own source or none. */
export const isMidiDevice = (value: string): boolean => value.startsWith(IN) || value.startsWith(OUT);

/** The MIDI input devices by name, after "No MIDI input". */
export async function midiInputs(): Promise<MidiChoice[]> {
  const a = await midiAccess();
  return [{ value: NO_MIDI, label: 'No MIDI input' }, ...[...(a?.inputs.values() ?? [])].map((d) => ({ value: IN + d.id, label: d.name || d.id }))];
}

/** The MIDI output devices by name, after "No MIDI output". */
export async function midiOutputs(): Promise<MidiChoice[]> {
  const a = await midiAccess();
  return [{ value: NO_MIDI, label: 'No MIDI output' }, ...[...(a?.outputs.values() ?? [])].map((d) => ({ value: OUT + d.id, label: d.name || d.id }))];
}

/** Opens MIDI input `value`: its messages go to `listener` until stop. None, or a device that is gone, sends none. */
export async function openMidiInput(value: string, listener: MidiListener): Promise<{ stop(): void }> {
  if (!value.startsWith(IN)) return { stop: () => undefined };
  const device = (await midiAccess())?.inputs.get(value.slice(IN.length));
  if (!device) return { stop: () => undefined };
  const on = (e: Event) => { const m = e as MIDIMessageEvent; if (m.data) listener(m.data, m.timeStamp); };
  device.addEventListener('midimessage', on);
  return { stop: () => device.removeEventListener('midimessage', on) };
}

/** Opens MIDI output `value`: each message is sent at its time. None, or a device that is gone, drops them. */
export async function openMidiOutput(value: string): Promise<{ send: MidiListener; stop(): void }> {
  const device = value.startsWith(OUT) ? (await midiAccess())?.outputs.get(value.slice(OUT.length)) : undefined;
  return {
    send: (data, time) => { try { device?.send(data, time || undefined); } catch { /* a message the device refuses (SysEx without permission) */ } },
    stop: () => undefined,
  };
}

/** Context seconds of a MIDI time (ms on performance.now's clock), and back, through the context's output timestamp:
 * the context time heard at that moment. */
export function midiClock(ctx: BaseAudioContext): { toContext(ms: number): number; toPerformance(s: number): number } {
  const ts = (ctx as AudioContext).getOutputTimestamp?.();
  const c = ts?.contextTime ?? ctx.currentTime, p = ts?.performanceTime ?? performance.now();
  return { toContext: (ms) => c + (ms - p) / 1000, toPerformance: (s) => p + (s - c) * 1000 };
}

const NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
/** A note's name with its octave: 60 is C4. */
export const noteName = (n: number): string => `${NAMES[n % 12]}${Math.floor(n / 12) - 1}`;

/** One message in words, for a node that shows what passes: "C4 on", "CC 64 127", "pitch bend +1024", "SysEx (6 bytes)". */
export function describeMidi(data: Uint8Array): string {
  const status = data[0] ?? 0, type = status & 0xf0;
  if (status === 0xf0) return `SysEx (${data.length} bytes)`;
  if (type === 0x90 && (data[2] ?? 0) > 0) return `${noteName(data[1] ?? 0)} on`;
  if (type === 0x80 || type === 0x90) return `${noteName(data[1] ?? 0)} off`;
  if (type === 0xb0) return `CC ${data[1]} ${data[2]}`;
  if (type === 0xe0) { const v = ((data[2] ?? 0) << 7 | (data[1] ?? 0)) - 8192; return `pitch bend ${v >= 0 ? '+' : ''}${v}`; }
  if (type === 0xc0) return `program ${data[1]}`;
  return [...data].map((b) => b.toString(16).padStart(2, '0')).join(' ');
}

/** A producer's or a triggered modulator's MIDI input (src/midi/voice.ts), for a patch node and a docs card: the voice
 * turns each message into its module's parameter changes on the frames due at the message's time. While MIDI is plugged
 * in (plugMidi), the voice owns the pitch and the level (the knobs then set its reference) and the module is silent
 * between notes; unplugged, the knobs play again. `silent`: the module started silent (its start values from
 * voice.silence()). */
export function liveVoice(ctx: BaseAudioContext, live: Live, voice: MidiVoice | null, silent: boolean) {
  let driving = 0;
  const apply = (events: readonly VoiceEvent[], ms: number) => {
    if (!events.length) return;
    // a change due now lands on the next frame; a later one (a delayed note, the steps of a level) on its own frame
    const base = Math.max(ctx.currentTime, ms ? midiClock(ctx).toContext(ms) : 0);
    for (const e of events) live.control.set(e.param, e.value, ms || e.after ? voiceFrame(base + e.after, ctx.sampleRate, live.first, live.control.position) : -1);
  };
  return {
    receive: (_port: string, data: Uint8Array, time: number) => { if (voice) apply(voice.message(data), time); },
    plugMidi: (delta: number) => {
      if (!voice) return;
      if (delta > 0 && driving++ === 0 && !silent) apply(voice.silence(), 0);
      if (delta < 0 && --driving === 0) { apply(voice.restore(), 0); silent = false; }
      if (driving > 0) silent = true;
    },
    set: (name: string, value: number) => {
      const events = voice?.knob(name, value) ?? [];
      if (voice && driving > 0 && voice.drives(name)) apply(events, 0);
      else live.control.set(name, value);
    },
  };
}

/** A module's own MIDI map (ProcessorSpec.midi: defuss_reverb's program changes and controllers, a drum machine's
 * notes) on a live module, for a patch node and a docs card: a message's changes reach the module when the message is
 * due, and the view's controls show them then (a program change recalls a preset, whose view then shows the program's
 * values). A producer takes them on the frame they are due, as its notes (liveVoice); a module with inputs on the next
 * frame after the main thread's timer.
 * Why the time on the main thread for a module with inputs: it counts its frames by the input it got, not by the
 * context's clock (Live.first), and a controller moved a few ms late is not heard; a drum hit a few ms late is. */
export function liveMidiMap(ctx: BaseAudioContext, live: Live, map: NonNullable<ProcessorSpec['midi']>, view?: HTMLElement) {
  const timers = new Set<ReturnType<typeof setTimeout>>(), producer = live.input.length === 0;
  const show = (changes: ReturnType<typeof map>) => { if (view) for (const c of changes) showValue(view, c.param, c.value); };
  const apply = (changes: ReturnType<typeof map>) => {
    for (const c of changes) live.control.set(c.param, c.value);
    show(changes);
  };
  return {
    receive: (_port: string, data: Uint8Array, time: number) => {
      const changes = map(data);
      if (!changes.length) return;
      const due = time ? midiClock(ctx).toContext(time) : 0;
      if (producer) {
        const frame = due > ctx.currentTime ? voiceFrame(due, ctx.sampleRate, live.first, live.control.position) : -1;
        for (const c of changes) live.control.set(c.param, c.value, frame);
      }
      const run = () => (producer ? show(changes) : apply(changes)), wait = Math.max(0, (due - ctx.currentTime) * 1000);
      if (wait < 1) return run();
      const t = setTimeout(() => { timers.delete(t); run(); }, wait);
      timers.add(t);
    },
    stop: () => { for (const t of timers) clearTimeout(t); timers.clear(); },
  };
}

/** Shows a value on a view's control as if it was set there: its input takes it and tells the view (and so the host,
 * which sends it to the module, where it is already). A knob through defuss-shadcn's runtime once it runs. */
function showValue(view: HTMLElement, name: string, value: number): void {
  const input = view.querySelector<HTMLInputElement | HTMLSelectElement>(`[data-param="${name}"]`);
  if (!input || !Number.isFinite(value)) return;
  const knob = input.closest<HTMLElement & { api?: unknown }>('.knob');
  const runtime = (globalThis as { df$?: { shadcn?: { knob?: { value(el: Element, v: number): void } } } }).df$?.shadcn?.knob;
  if (knob?.api && runtime) return runtime.value(knob, value);
  const box = input instanceof HTMLInputElement && input.type === 'checkbox';
  if (box) input.checked = value !== 0;
  else input.value = String(value);
  if (!knob) input.dispatchEvent(new Event(box || input.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
}
