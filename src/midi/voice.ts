/** MIDI into a module's parameters (plans/2026-12-09_22-58_midi-producers-transformer.md D1, D4): one voice per
 * module, last-note priority. A table per module names the parameters that MIDI drives: the pitch (an oscillator's
 * `note`, the sample source's `transpose`), the level, the event that starts a note (`noteOn`, `restart`) and the gate
 * (the envelope's `gate`). Every other parameter stays on its knob.
 * Why a table on the main thread rather than a MIDI port in each Wasm module: the modules already take these
 * parameters on exact frames (Control.set), and the MIDI is already on the main thread.
 *
 * Notes. The held notes form a stack. A note-on goes on top and sounds. Its note-off takes it out, and if it was on
 * top, the newest note still held sounds instead (its pitch and level, without a new start); with none held, the
 * voice releases. A note held twice (two note-ons of one channel and key, from a note repeater) needs two note-offs.
 * A note-on of velocity 0 is a note-off; CC 120 (all sound off) and CC 123 (all notes off) release every note.
 * Pitch bend moves the pitch by 2 x bend / 8192 semitones (the General MIDI default range, ±2 semitones, D3), per
 * channel.
 * Level. The knob's level is the level at velocity 127. In dB, velocity v adds 40 log10(v / 127); in linear units
 * (the sample source, whose gain is level squared) the level is the knob's times v / 127. Both give the amplitude
 * (v / 127)^2. A release sets the level's floor. A parameter whose module does not glide it (noise) moves in eight
 * steps over 5 ms.
 * VERIFIED: tests/midi/voice.test.ts. */

/** A parameter change a message causes, `after` seconds after the message. */
export interface VoiceEvent {
  param: string;
  value: number;
  after: number;
}

/** The parameters MIDI drives in a module. */
export interface VoiceMap {
  /** The parameter set to the note's pitch less `offset` (the sample source's transpose is the note less 60). */
  pitch?: { param: string; offset: number };
  /** The parameter set from the velocity: in dB or linear, `floor` on release; `steps` for a module that sets it at
   * once. */
  level?: { param: string; scale: 'db' | 'linear'; floor: number; steps?: boolean };
  /** An event parameter set to 1 on every note-on (a restart, a new random value). */
  trigger?: string;
  /** A parameter set to 1 on every note-on and to 0 when the last held note ends. */
  gate?: string;
}

const OSCILLATOR: VoiceMap = { pitch: { param: 'note', offset: 0 }, level: { param: 'level', scale: 'db', floor: -120 } };

/** The modules that take MIDI, by module name: the producers, the trigger random and the envelope. */
export const VOICES: Readonly<Record<string, VoiceMap>> = {
  sine: OSCILLATOR,
  saw: OSCILLATOR,
  triangle: OSCILLATOR,
  square: OSCILLATOR,
  noise: { level: { param: 'level', scale: 'db', floor: -120, steps: true } },
  sample_source: { pitch: { param: 'transpose', offset: 60 }, level: { param: 'level', scale: 'linear', floor: 0 }, trigger: 'noteOn' },
  arp: { trigger: 'restart' },
  parameter_producer: { trigger: 'restart' },
  trigger_random: { trigger: 'noteOn' },
  envelope: { gate: 'gate' },
};

/** Semitones of a full pitch bend (General MIDI's default range). */
export const BEND_RANGE = 2;
/** Seconds and steps of a level change for a module that does not glide it. */
const STEP_TIME = 0.005, STEPS = 8;

interface Held { channel: number; note: number; velocity: number; count: number }

export class MidiVoice {
  private readonly stack: Held[] = [];
  private readonly bend = new Float64Array(16);
  private readonly knobs: Record<string, number>;
  /** The level last sent, for the steps of the next change. */
  private level: number | null = null;

  constructor(readonly map: VoiceMap, knobs: Readonly<Record<string, number>>) {
    this.knobs = { ...knobs };
    if (map.level) this.level = knobs[map.level.param] ?? null;
  }

  /** The note sounding, or null. */
  get sounding(): { channel: number; note: number; velocity: number } | null {
    const top = this.stack.at(-1);
    return top ? { channel: top.channel, note: top.note, velocity: top.velocity } : null;
  }

  /** Whether the voice drives parameter `name` (its knob then only sets the voice's reference). */
  drives(name: string): boolean {
    const m = this.map;
    return name === m.pitch?.param || name === m.level?.param;
  }

  /** The events of one message. Unknown and malformed messages cause none. */
  message(data: Uint8Array): VoiceEvent[] {
    const status = data[0] ?? 0, type = status & 0xf0, channel = status & 0x0f;
    if (status >= 0xf0 || data.length < 2) return [];
    if (type === 0x90 && (data[2] ?? 0) > 0) return this.noteOn(channel, data[1]!, data[2]!);
    if (type === 0x80 || type === 0x90) return this.noteOff(channel, data[1]!);
    if (type === 0xb0 && (data[1] === 120 || data[1] === 123)) return this.silence();
    if (type === 0xe0 && data.length >= 3) {
      this.bend[channel] = ((((data[2]! & 0x7f) << 7) | (data[1]! & 0x7f)) - 8192) / 8192 * BEND_RANGE;
      const top = this.stack.at(-1);
      return top && top.channel === channel ? this.pitch(top) : [];
    }
    return [];
  }

  /** Knob `name` turned to `value`: the events that keep what the voice drives right. A pitch knob does nothing
   * while MIDI plays the notes; a level knob moves a held note's level. */
  knob(name: string, value: number): VoiceEvent[] {
    this.knobs[name] = value;
    const top = this.stack.at(-1);
    return name === this.map.level?.param && top ? this.levelTo(this.levelOf(top.velocity)) : [];
  }

  /** Every note released: the level at its floor and the gate shut (when MIDI starts to drive the module, and on
   * CC 120 and 123). */
  silence(): VoiceEvent[] {
    this.stack.length = 0;
    const out: VoiceEvent[] = [];
    if (this.map.level) out.push(...this.levelTo(this.map.level.floor));
    if (this.map.gate) out.push({ param: this.map.gate, value: 0, after: 0 });
    return out;
  }

  /** The knobs' own pitch and level again (when MIDI stops driving the module). */
  restore(): VoiceEvent[] {
    this.stack.length = 0;
    this.bend.fill(0);
    const out: VoiceEvent[] = [];
    const { pitch, level } = this.map;
    if (pitch && pitch.param in this.knobs) out.push({ param: pitch.param, value: this.knobs[pitch.param]!, after: 0 });
    if (level && level.param in this.knobs) out.push(...this.levelTo(this.knobs[level.param]!));
    return out;
  }

  private noteOn(channel: number, note: number, velocity: number): VoiceEvent[] {
    const k = this.stack.findIndex((h) => h.channel === channel && h.note === note);
    const held = k >= 0 ? this.stack.splice(k, 1)[0]! : { channel, note, velocity, count: 0 };
    held.count++;
    held.velocity = velocity;
    this.stack.push(held);
    const out = this.pitch(held);
    if (this.map.level) out.push(...this.levelTo(this.levelOf(velocity)));
    if (this.map.trigger) out.push({ param: this.map.trigger, value: 1, after: 0 });
    if (this.map.gate) out.push({ param: this.map.gate, value: 1, after: 0 });
    return out;
  }

  private noteOff(channel: number, note: number): VoiceEvent[] {
    const k = this.stack.findIndex((h) => h.channel === channel && h.note === note);
    if (k < 0) return [];
    const held = this.stack[k]!, top = k === this.stack.length - 1;
    if (--held.count > 0) return [];
    this.stack.splice(k, 1);
    if (!top) return [];
    const next = this.stack.at(-1);
    if (!next) return this.silence();
    // back to the newest note still held, without a new start
    const out = this.pitch(next);
    if (this.map.level) out.push(...this.levelTo(this.levelOf(next.velocity)));
    return out;
  }

  private pitch(held: Held): VoiceEvent[] {
    const p = this.map.pitch;
    return p ? [{ param: p.param, value: held.note + this.bend[held.channel]! - p.offset, after: 0 }] : [];
  }

  /** The level of a note of velocity `v` at the knob's level. */
  private levelOf(v: number): number {
    const l = this.map.level!, knob = this.knobs[l.param] ?? 0, share = Math.min(127, Math.max(1, v)) / 127;
    return l.scale === 'db' ? Math.max(l.floor, knob + 40 * Math.log10(share)) : knob * share;
  }

  private levelTo(value: number): VoiceEvent[] {
    const l = this.map.level!, from = this.level;
    this.level = value;
    if (!l.steps || from === null || from === value) return [{ param: l.param, value, after: 0 }];
    return Array.from({ length: STEPS }, (_, k) => ({ param: l.param, value: from + (value - from) * (k + 1) / STEPS, after: STEP_TIME * k / STEPS }));
  }
}

/** The frame of a module without inputs at which a change due at context time `seconds` lands: its frame k is
 * computed in the render quantum at context frame `first` + k (Live.first). A frame already computed (before `position`,
 * the frames it has made) becomes -1, the next one; so does any frame before the module started. */
export function voiceFrame(seconds: number, rate: number, first: number | null, position: number): number {
  if (first === null) return -1;
  const frame = Math.round(seconds * rate) - first;
  return frame < position ? -1 : frame;
}
