const ALGORITHMS = ["Can't Go Wrong", "Note Repeater", "Microtuner", "Humanizer"];
const KEYS = ["C", "C\u266F", "D", "E\u266D", "E", "F", "F\u266F", "G", "A\u266D", "A", "B\u266D", "B"];
const TUNING = ["tuneC", "tuneCs", "tuneD", "tuneEb", "tuneE", "tuneF", "tuneFs", "tuneG", "tuneAb", "tuneA", "tuneBb", "tuneB"];
const SCALES = [
  { name: "major (Ionian)", steps: [0, 2, 4, 5, 7, 9, 11] },
  { name: "minor (Aeolian)", steps: [0, 2, 3, 5, 7, 8, 10] },
  { name: "Dorian", steps: [0, 2, 3, 5, 7, 9, 10] },
  { name: "Phrygian", steps: [0, 1, 3, 5, 7, 8, 10] },
  { name: "Lydian", steps: [0, 2, 4, 6, 7, 9, 11] },
  { name: "Mixolydian", steps: [0, 2, 4, 5, 7, 9, 10] },
  { name: "Locrian", steps: [0, 1, 3, 5, 6, 8, 10] },
  { name: "harmonic minor", steps: [0, 2, 3, 5, 7, 8, 11] },
  { name: "melodic minor", steps: [0, 2, 3, 5, 7, 9, 11] },
  { name: "Phrygian dominant", steps: [0, 1, 4, 5, 7, 8, 10] },
  { name: "Lydian dominant", steps: [0, 2, 4, 6, 7, 9, 10] },
  { name: "altered", steps: [0, 1, 3, 4, 6, 8, 10] },
  { name: "Hungarian minor", steps: [0, 2, 3, 6, 7, 8, 11] },
  { name: "double harmonic major", steps: [0, 1, 4, 5, 7, 8, 11] },
  { name: "major pentatonic", steps: [0, 2, 4, 7, 9] },
  { name: "minor pentatonic", steps: [0, 3, 5, 7, 10] },
  { name: "blues", steps: [0, 3, 5, 6, 7, 10] },
  { name: "whole tone", steps: [0, 2, 4, 6, 8, 10] },
  { name: "diminished (whole-half)", steps: [0, 2, 3, 5, 6, 8, 9, 11] },
  { name: "diminished (half-whole)", steps: [0, 1, 3, 4, 6, 7, 9, 10] }
];
function quantize(note, key, scale) {
  const steps = SCALES[scale]?.steps ?? SCALES[0].steps;
  const base = note - ((note - key) % 12 + 12) % 12;
  let best = -1;
  for (const octave of [-12, 0, 12])
    for (const s of steps) {
      const q = base + octave + s;
      if (q < 0 || q > 127) continue;
      const d = Math.abs(q - note), b = Math.abs(best - note);
      if (best < 0 || d < b || d === b && q < best) best = q;
    }
  return best;
}
const bendBy = (bend, cents) => Math.max(0, Math.min(16383, Math.round(bend + cents * 8192 / (100 * 2))));
const bendMessage = (channel, value) => Uint8Array.of(224 | channel, value & 127, value >> 7);
function generator(seed) {
  let a = seed >>> 0;
  return () => {
    a = a + 1831565813 >>> 0;
    let t = a;
    t = Math.imul(t ^ t >>> 15, t | 1);
    t ^= t + Math.imul(t ^ t >>> 7, t | 61);
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
class MidiTransformer {
  /** The plans of the notes held, oldest first, per channel and key. */
  plans = /* @__PURE__ */ new Map();
  /** Per channel: the incoming bend and the cents last added to it. */
  bendIn = new Float64Array(16).fill(8192);
  offset = new Float64Array(16);
  random;
  constructor(seed = 1) {
    this.random = generator(seed);
  }
  /** The output of one message at `time` ms under settings `s`. */
  process(data, time, s) {
    const status = data[0] ?? 0, type = status & 240, channel = status & 15;
    if (status >= 240 || data.length < 3) return [{ data, time }];
    const key = channel << 7 | data[1] & 127;
    if (type === 144 && data[2] > 0) return this.noteOn(channel, data[1], data[2], time, s, key);
    if (type === 128 || type === 144 || type === 160) {
      const held = this.plans.get(key);
      const plan = type === 160 ? held?.at(-1) : held?.shift();
      if (held && !held.length) this.plans.delete(key);
      if (!plan) return [{ data, time }];
      return plan.copies.map((c) => ({ data: Uint8Array.of(status, c.note, data[2]), time: time + c.delay }));
    }
    if (type === 224) {
      this.bendIn[channel] = (data[2] & 127) << 7 | data[1] & 127;
      return this.offset[channel] ? [{ data: bendMessage(channel, bendBy(this.bendIn[channel], this.offset[channel])), time }] : [{ data, time }];
    }
    return [{ data, time }];
  }
  noteOn(channel, note, velocity, time, s, key) {
    const algorithm = Math.round(s.algorithm ?? 0);
    let copies = [{ note, delay: 0 }], cents = 0, v = velocity;
    if (algorithm === 0) copies = [{ note: quantize(note, Math.round(s.key ?? 0), Math.round(s.scale ?? 0)), delay: 0 }];
    else if (algorithm === 1) {
      const repeats = Math.max(0, Math.round(s.repeats ?? 0)), delay = Math.max(0, s.delay ?? 0);
      copies = Array.from({ length: repeats + 1 }, (_, k) => ({ note, delay: k * delay }));
    } else if (algorithm === 2) cents = s[TUNING[note % 12]] ?? 0;
    else if (algorithm === 3) {
      const params = Math.round(s.mode ?? 0) === 1, timing = Math.max(0, s.timing ?? 0), dv = s.velocity ?? 0, dc = s.detune ?? 0;
      const spread = (range) => (2 * this.random() - 1) * Math.abs(range);
      const delay = params ? timing : this.random() * timing;
      v = Math.round(velocity + (params ? dv : spread(dv)));
      cents = params ? dc : spread(dc);
      copies = [{ note, delay }];
    }
    v = Math.max(1, Math.min(127, v));
    const plans = this.plans.get(key) ?? [];
    plans.push({ copies });
    this.plans.set(key, plans);
    const out = [];
    if (cents || this.offset[channel]) {
      this.offset[channel] = cents;
      out.push({ data: bendMessage(channel, bendBy(this.bendIn[channel], cents)), time: time + copies[0].delay });
    }
    for (const c of copies) out.push({ data: Uint8Array.of(144 | channel, c.note, v), time: time + c.delay });
    return out;
  }
}

export { ALGORITHMS as A, KEYS as K, MidiTransformer as M, SCALES as S, TUNING as T, quantize as q };
