const OSCILLATOR = { pitch: { param: "note", offset: 0 }, level: { param: "level", scale: "db", floor: -120 } };
const VOICES = {
  sine: OSCILLATOR,
  saw: OSCILLATOR,
  triangle: OSCILLATOR,
  square: OSCILLATOR,
  noise: { level: { param: "level", scale: "db", floor: -120, steps: true } },
  sample_source: { pitch: { param: "transpose", offset: 60 }, level: { param: "level", scale: "linear", floor: 0 }, trigger: "noteOn" },
  arp: { trigger: "restart" },
  parameter_producer: { trigger: "restart" },
  trigger_random: { trigger: "noteOn" },
  envelope: { gate: "gate" }
};
const BEND_RANGE = 2;
const STEP_TIME = 5e-3, STEPS = 8;
class MidiVoice {
  constructor(map, knobs) {
    this.map = map;
    this.knobs = { ...knobs };
    if (map.level) this.level = knobs[map.level.param] ?? null;
  }
  map;
  stack = [];
  bend = new Float64Array(16);
  knobs;
  /** The level last sent, for the steps of the next change. */
  level = null;
  /** The note sounding, or null. */
  get sounding() {
    const top = this.stack.at(-1);
    return top ? { channel: top.channel, note: top.note, velocity: top.velocity } : null;
  }
  /** Whether the voice drives parameter `name` (its knob then only sets the voice's reference). */
  drives(name) {
    const m = this.map;
    return name === m.pitch?.param || name === m.level?.param;
  }
  /** The events of one message. Unknown and malformed messages cause none. */
  message(data) {
    const status = data[0] ?? 0, type = status & 240, channel = status & 15;
    if (status >= 240 || data.length < 2) return [];
    if (type === 144 && (data[2] ?? 0) > 0) return this.noteOn(channel, data[1], data[2]);
    if (type === 128 || type === 144) return this.noteOff(channel, data[1]);
    if (type === 176 && (data[1] === 120 || data[1] === 123)) return this.silence();
    if (type === 224 && data.length >= 3) {
      this.bend[channel] = (((data[2] & 127) << 7 | data[1] & 127) - 8192) / 8192 * BEND_RANGE;
      const top = this.stack.at(-1);
      return top && top.channel === channel ? this.pitch(top) : [];
    }
    return [];
  }
  /** Knob `name` turned to `value`: the events that keep what the voice drives right. A pitch knob does nothing
   * while MIDI plays the notes; a level knob moves a held note's level. */
  knob(name, value) {
    this.knobs[name] = value;
    const top = this.stack.at(-1);
    return name === this.map.level?.param && top ? this.levelTo(this.levelOf(top.velocity)) : [];
  }
  /** Every note released: the level at its floor and the gate shut (when MIDI starts to drive the module, and on
   * CC 120 and 123). */
  silence() {
    this.stack.length = 0;
    const out = [];
    if (this.map.level) out.push(...this.levelTo(this.map.level.floor));
    if (this.map.gate) out.push({ param: this.map.gate, value: 0, after: 0 });
    return out;
  }
  /** The knobs' own pitch and level again (when MIDI stops driving the module). */
  restore() {
    this.stack.length = 0;
    this.bend.fill(0);
    const out = [];
    const { pitch, level } = this.map;
    if (pitch && pitch.param in this.knobs) out.push({ param: pitch.param, value: this.knobs[pitch.param], after: 0 });
    if (level && level.param in this.knobs) out.push(...this.levelTo(this.knobs[level.param]));
    return out;
  }
  noteOn(channel, note, velocity) {
    const k = this.stack.findIndex((h) => h.channel === channel && h.note === note);
    const held = k >= 0 ? this.stack.splice(k, 1)[0] : { channel, note, velocity, count: 0 };
    held.count++;
    held.velocity = velocity;
    this.stack.push(held);
    const out = this.pitch(held);
    if (this.map.level) out.push(...this.levelTo(this.levelOf(velocity)));
    if (this.map.trigger) out.push({ param: this.map.trigger, value: 1, after: 0 });
    if (this.map.gate) out.push({ param: this.map.gate, value: 1, after: 0 });
    return out;
  }
  noteOff(channel, note) {
    const k = this.stack.findIndex((h) => h.channel === channel && h.note === note);
    if (k < 0) return [];
    const held = this.stack[k], top = k === this.stack.length - 1;
    if (--held.count > 0) return [];
    this.stack.splice(k, 1);
    if (!top) return [];
    const next = this.stack.at(-1);
    if (!next) return this.silence();
    const out = this.pitch(next);
    if (this.map.level) out.push(...this.levelTo(this.levelOf(next.velocity)));
    return out;
  }
  pitch(held) {
    const p = this.map.pitch;
    return p ? [{ param: p.param, value: held.note + this.bend[held.channel] - p.offset, after: 0 }] : [];
  }
  /** The level of a note of velocity `v` at the knob's level. */
  levelOf(v) {
    const l = this.map.level, knob = this.knobs[l.param] ?? 0, share = Math.min(127, Math.max(1, v)) / 127;
    return l.scale === "db" ? Math.max(l.floor, knob + 40 * Math.log10(share)) : knob * share;
  }
  levelTo(value) {
    const l = this.map.level, from = this.level;
    this.level = value;
    if (!l.steps || from === null || from === value) return [{ param: l.param, value, after: 0 }];
    return Array.from({ length: STEPS }, (_, k) => ({ param: l.param, value: from + (value - from) * (k + 1) / STEPS, after: STEP_TIME * k / STEPS }));
  }
}
function voiceFrame(seconds, rate, first, position) {
  if (first === null) return -1;
  const frame = Math.round(seconds * rate) - first;
  return frame < position ? -1 : frame;
}

export { BEND_RANGE as B, MidiVoice as M, VOICES as V, voiceFrame as v };
