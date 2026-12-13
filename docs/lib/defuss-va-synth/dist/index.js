// src/index.ts
import { identifyFirmware, describeFirmware, FIRMWARE, FREE_JP8000_SHA256 } from "./firmware-host.js";

// src/synth.ts
import { VaSynth as FirmwareLive, OfflineVaSynth as FirmwareOffline } from "./firmware-host.js";

// src/transport/session.ts
function assetURL(value) {
  const base = new URL(value?.href ?? "./", import.meta.url);
  if (!base.pathname.endsWith("/")) base.pathname += "/";
  return base;
}
function validatePreroll(frames, rate) {
  if (!Number.isSafeInteger(frames) || frames < 0 || frames > rate * 30) throw new RangeError("prerollFrames must be between zero and thirty seconds at the output sample rate");
  return frames;
}

// src/ls101/commands.json
var commands_default = {
  load: 1,
  play: 2,
  rest: 3,
  legato: 4,
  tie: 5,
  hold: 6,
  transposeKey: 7,
  arp: 8,
  clockSource: 9,
  clockEdge: 10,
  midiTick: 11,
  start: 12,
  continue: 13,
  stop: 14,
  cv: 15,
  disconnectCV: 16,
  gate: 17,
  panic: 18,
  pattern: 19,
  readPattern: 20,
  trace: 21,
  mark: 22,
  traceReply: 23,
  releaseAll: 24,
  monitorCV: 25,
  jacks: 26
};

// src/ls101/panel.json
var panel_default = {
  lfoRate: { cc: 76, label: "Rate", group: "Modulator", initial: 80, choices: [] },
  lfoWave: { cc: 77, label: "Waveform", group: "Modulator", initial: 0, choices: ["Triangle", "Square", "Random", "Noise"] },
  range: { cc: 20, label: "Range", group: "Oscillator", initial: 1, choices: ["16\u2032", "8\u2032", "4\u2032", "2\u2032"] },
  vcoMod: { cc: 21, label: "Pitch mod", group: "Oscillator", initial: 0, choices: [] },
  width: { cc: 22, label: "Pulse width", group: "Oscillator", initial: 36, choices: [] },
  pwm: { cc: 23, label: "PWM source", group: "Oscillator", initial: 1, choices: ["Envelope", "Manual", "LFO"] },
  pulse: { cc: 24, label: "Pulse", group: "Source mixer", initial: 52, choices: [] },
  saw: { cc: 25, label: "Saw", group: "Source mixer", initial: 98, choices: [] },
  sub: { cc: 26, label: "Sub", group: "Source mixer", initial: 74, choices: [] },
  noise: { cc: 27, label: "Noise", group: "Source mixer", initial: 0, choices: [] },
  subMode: { cc: 28, label: "Sub waveform", group: "Source mixer", initial: 0, choices: ["\u22121 oct square", "\u22122 oct square", "\u22122 oct pulse"] },
  cutoff: { cc: 74, label: "Cutoff", group: "Filter", initial: 69, choices: [] },
  resonance: { cc: 71, label: "Resonance", group: "Filter", initial: 51, choices: [] },
  vcfEnv: { cc: 79, label: "Envelope", group: "Filter", initial: 64, choices: [] },
  vcfMod: { cc: 29, label: "LFO", group: "Filter", initial: 0, choices: [] },
  keyFollow: { cc: 30, label: "Key follow", group: "Filter", initial: 48, choices: [] },
  vcaMode: { cc: 31, label: "Amplifier", group: "Envelope", initial: 0, choices: ["Envelope", "Gate"] },
  trigger: { cc: 85, label: "Trigger", group: "Envelope", initial: 0, choices: ["Gate + trig", "Gate", "LFO"] },
  attack: { cc: 73, label: "Attack", group: "Envelope", initial: 0, choices: [] },
  decay: { cc: 75, label: "Decay", group: "Envelope", initial: 75, choices: [] },
  sustain: { cc: 70, label: "Sustain", group: "Envelope", initial: 62, choices: [] },
  release: { cc: 72, label: "Release", group: "Envelope", initial: 44, choices: [] },
  tune: { cc: 86, label: "Tune", group: "Performance", initial: 64, choices: [] },
  octave: { cc: 87, label: "Transpose", group: "Performance", initial: 1, choices: ["Low", "Middle", "High"] },
  porta: { cc: 65, label: "Portamento", group: "Performance", initial: 1, choices: ["Auto", "Off", "On"] },
  portaTime: { cc: 5, label: "Glide time", group: "Performance", initial: 46, choices: [] },
  bendVco: { cc: 88, label: "VCO bend", group: "Performance", initial: 21, choices: [] },
  bendVcf: { cc: 89, label: "VCF bend", group: "Performance", initial: 0, choices: [] },
  leverMod: { cc: 90, label: "Lever LFO", group: "Performance", initial: 48, choices: [] },
  volume: { cc: 7, label: "Volume", group: "Performance", initial: 100, choices: [] }
};

// src/ls101/protocol.ts
var LS101_PANEL = panel_default;
var LS101_KEYS = Object.keys(panel_default);
var LS101_INIT = Object.fromEntries(LS101_KEYS.map((k) => [k, panel_default[k].initial]));
function isLs101Patch(p) {
  if (!p || typeof p !== "object") return false;
  return LS101_KEYS.every((k) => {
    const v = p[k];
    return typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= (panel_default[k].choices.length - 1 < 0 ? 127 : panel_default[k].choices.length - 1);
  });
}
function integer(v, max) {
  if (!Number.isInteger(v) || v < 0 || v > max) throw new RangeError(`Expected an integer from 0 to ${max}`);
  return v;
}
function ls101Control(key, value) {
  const { cc, choices } = panel_default[key], n = choices.length;
  integer(value, n ? n - 1 : 127);
  return Uint8Array.of(176, cc, n ? Math.round(127 * value / (n - 1)) : value);
}
function ls101Patch(p) {
  if (!isLs101Patch(p)) throw new RangeError("Invalid LS-101 patch");
  return LS101_KEYS.map((k) => ls101Control(k, p[k]));
}
var LS101_ID = [240, 125, 83, 49];
var LS101_OP = commands_default;
function ls101Command(command, value = 0) {
  const max = command === "arp" ? 3 : command === "gate" || command === "clockSource" ? 2 : ["legato", "hold", "transposeKey", "clockEdge", "trace", "mark", "monitorCV"].includes(command) ? 1 : 0;
  return Uint8Array.of(...LS101_ID, LS101_OP[command], integer(value, max), 247);
}
function ls101CV(volts) {
  if (!Number.isFinite(volts) || volts < 0 || volts > 7) throw new RangeError("CV input is 0..7 V");
  const v = Math.round(volts * 16383 / 7);
  return Uint8Array.of(...LS101_ID, LS101_OP.cv, v & 127, v >> 7, 247);
}
function ls101Pattern(steps) {
  if (!Array.isArray(steps) || steps.length > 100) throw new RangeError("A sequence holds at most 100 steps");
  const data = [];
  for (const step of steps) {
    if (!step || step.note !== null && (!Number.isInteger(step.note) || step.note < 41 || step.note > 104) || step.legato !== void 0 && typeof step.legato !== "boolean")
      throw new RangeError("Invalid sequence step");
    const code = step.note === null ? 0 : step.note + 13;
    data.push(code & 127, code >> 7 | (step.legato && code ? 2 : 0));
  }
  return Uint8Array.of(...LS101_ID, LS101_OP.pattern, ...data, 247);
}
function decodeLs101Pattern(bytes) {
  if (!isLs101Message(bytes) || bytes[4] !== LS101_OP.pattern || bytes.length % 2 || bytes.length > 206) return;
  const steps = [];
  for (let i = 5; i < bytes.length - 1; i += 2) {
    const hi = bytes[i + 1], code = bytes[i] + ((hi & 1) << 7);
    if (hi > 3 || bytes[i] > 127 || code > 152 || !code && hi) return;
    steps.push({ note: code ? code - 13 : null, legato: !!(hi & 2) });
  }
  return steps;
}
function isLs101Message(bytes) {
  return bytes.length >= 6 && LS101_ID.every((v, i) => bytes[i] === v) && bytes[bytes.length - 1] === 247;
}
function ls101Midi(data, channel = 0) {
  const op = data[0];
  if (data.length === 1) {
    const command = { 248: "midiTick", 250: "start", 251: "continue", 252: "stop" }[op];
    return command ? ls101Command(command) : null;
  }
  if (op < 128 || op >= 240 || channel && (op & 15) + 1 !== channel) return null;
  const kind = op >> 4;
  if (![8, 9, 11, 14].includes(kind) || data.length !== 3 || data[1] > 127 || data[2] > 127) return null;
  return Uint8Array.from(data);
}
function encodeLs101Trace(frame, packet2) {
  const data = new Uint8Array(14 + packet2.length * 2);
  data.set(LS101_ID);
  data[4] = LS101_OP.traceReply;
  for (let i = 5; i < 13; i++) {
    data[i] = frame % 128;
    frame = Math.floor(frame / 128);
  }
  for (let i = 0; i < packet2.length; i++) {
    data[13 + i * 2] = packet2[i] & 127;
    data[14 + i * 2] = packet2[i] >> 7;
  }
  data[data.length - 1] = 247;
  return data;
}
function decodeLs101Trace(bytes) {
  if (!isLs101Message(bytes) || bytes[4] !== LS101_OP.traceReply || bytes.length < 16 || bytes.length % 2) return;
  let frame = 0;
  for (let i = 12; i >= 5; i--) frame = frame * 128 + bytes[i];
  if (!Number.isSafeInteger(frame)) return;
  const packet2 = new Uint8Array((bytes.length - 14) / 2);
  for (let i = 0; i < packet2.length; i++) packet2[i] = bytes[13 + 2 * i] + 128 * bytes[14 + 2 * i];
  return { frame, bytes: packet2 };
}
function decodeLs101Jacks(bytes) {
  if (!isLs101Message(bytes) || bytes[4] !== LS101_OP.jacks || bytes.length !== 16) return;
  let frame = 0;
  for (let i = 12; i >= 5; i--) frame = frame * 128 + bytes[i];
  if (!Number.isSafeInteger(frame) || bytes[13] > 60 || bytes[14] > 1) return;
  return { frame, cv: bytes[13] / 12, gate: 12 * bytes[14] };
}
function encodeLs101Jacks(frame, state) {
  const b = Uint8Array.of(...LS101_ID, LS101_OP.jacks, 0, 0, 0, 0, 0, 0, 0, 0, state & 127, state >> 7, 247);
  for (let i = 5; i < 13; i++) {
    b[i] = frame % 128;
    frame = Math.floor(frame / 128);
  }
  return b;
}

// src/ls101/device.ts
var names = [
  "gate",
  "note",
  "envelope",
  "pitch",
  "loading",
  "playing",
  "steps",
  "step",
  "arp",
  "hold",
  "keyTranspose",
  "clockSource",
  "clock",
  "triggers",
  "cvOutVolts",
  "gateOutVolts",
  "voiceGate",
  "lfoLamp",
  "panelHold",
  "writeStep",
  "externalGate",
  "cvConnected"
];
async function openLs101Device(rate, assets, preroll = 0) {
  if (!Number.isSafeInteger(rate) || rate < 8e3 || rate > 192e3) throw new RangeError("Unsupported output rate");
  const url = new URL("ls101_engine.wasm", assets);
  let bytes;
  if (url.protocol === "file:" && typeof process !== "undefined" && process.versions.node) {
    bytes = await (await import("node:fs/promises")).readFile(url);
  } else {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`Could not load LS-101 engine (${r.status})`);
    bytes = new Uint8Array(await r.arrayBuffer());
  }
  const { instance } = await WebAssembly.instantiate(Uint8Array.from(bytes));
  const core = instance.exports;
  core.ls_init(rate);
  const buffer = new Float32Array(core.memory.buffer, core.ls_render(0), 128);
  let frames = 0, closed = false, trace = false;
  const jacks = new Uint8Array(core.memory.buffer, core.ls_jacks(), 128);
  let monitor = false, previousJack = -1;
  const output = [];
  let head = 0, pendingBytes = 0, droppedBytes = 0;
  let patternDue;
  function enqueue(packet2) {
    if (packet2.length > 1024 * 1024) {
      droppedBytes += packet2.length;
      return;
    }
    output.push(packet2);
    pendingBytes += packet2.length;
    while (pendingBytes > 1024 * 1024) {
      const length = output[head++].length;
      pendingBytes -= length;
      droppedBytes += length;
    }
    if (head >= 256 && head * 2 >= output.length) {
      output.splice(0, head);
      head = 0;
    }
  }
  function reportPattern() {
    const steps = [];
    for (let i = 0; i < core.ls_state(6); i++) {
      const code = core.ls_step(i);
      steps.push({ note: code ? (code >> 1) - 13 : null, legato: !!(code & 1) });
    }
    enqueue(ls101Pattern(steps));
  }
  function check() {
    if (closed) throw new Error("Device closed");
  }
  return {
    render(left, right, offset, length) {
      check();
      if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 || offset + length > Math.min(left.length, right.length))
        throw new RangeError("Invalid stereo render range");
      for (let i = 0; i < length; i += 128) {
        const n = Math.min(128, length - i);
        core.ls_render(n);
        if (monitor)
          for (let j = 0; j < n; j++) {
            const state = jacks[j];
            if (state !== previousJack) {
              enqueue(encodeLs101Jacks(frames - preroll + i + j, state));
              previousJack = state;
            }
          }
        const mono = n === 128 ? buffer : buffer.subarray(0, n);
        left.set(mono, offset + i);
        right.set(mono, offset + i);
      }
      frames += length;
      if (patternDue !== void 0 && frames >= patternDue) {
        patternDue = void 0;
        reportPattern();
      }
    },
    midi(bytes2) {
      check();
      const privateOp = isLs101Message(bytes2) ? bytes2[4] : 0;
      if (privateOp === LS101_OP.trace && bytes2.length === 7) {
        trace = !!bytes2[5];
        return;
      }
      if (privateOp === LS101_OP.monitorCV && bytes2.length === 7) {
        monitor = !!bytes2[5];
        previousJack = -1;
        core.ls_command(LS101_OP.monitorCV, Number(monitor), 0);
        return;
      }
      if (bytes2[0] === 240 && !privateOp) return;
      if (trace && privateOp !== LS101_OP.readPattern) enqueue(encodeLs101Trace(frames - preroll, bytes2));
      if (bytes2[0] !== 240) {
        core.ls_midi(bytes2[0], bytes2[1] ?? 0, bytes2[2] ?? 0);
        return;
      }
      if (!isLs101Message(bytes2)) return;
      const op = bytes2[4];
      if (op === LS101_OP.pattern) {
        const steps = decodeLs101Pattern(bytes2);
        if (!steps || steps.some((s) => s.note !== null && (s.note < 41 || s.note > 104))) return;
        core.ls_pattern_begin();
        for (const step of steps) core.ls_pattern_add(step.note ?? -128, Number(step.legato));
      } else if (op === LS101_OP.readPattern && bytes2.length === 7) {
        patternDue = frames + Math.ceil(rate * 0.025);
      } else if (op === LS101_OP.cv && bytes2.length === 8 || op !== LS101_OP.cv && bytes2.length === 7)
        core.ls_command(op, bytes2[5], bytes2[6]);
    },
    takeMidiOut() {
      if (!pendingBytes) return new Uint8Array(0);
      const bytes2 = new Uint8Array(pendingBytes);
      let at = 0;
      for (let i = head; i < output.length; i++) {
        bytes2.set(output[i], at);
        at += output[i].length;
      }
      output.length = head = pendingBytes = 0;
      return bytes2;
    },
    stats() {
      return {
        nativeRate: rate,
        outputRate: rate,
        nativeFrames: frames,
        midiOutDroppedBytes: droppedBytes,
        oversample: 2,
        ...Object.fromEntries(names.map((n, i) => [n, core.ls_state(i)]))
      };
    },
    close() {
      closed = true;
      output.length = 0;
    }
  };
}

// src/la303/protocol.ts
var LA303_CONTROLS = ["tune", "cutoff", "resonance", "envMod", "decay", "accent", "volume", "waveform"];
var LA303_RAM_NIBBLES = 3072;
var id = [240, 125, 76, 51];
var LA303_OP = {
  control: 1,
  tempo: 2,
  mode: 3,
  track: 4,
  run: 5,
  sync: 6,
  clock: 7,
  key: 8,
  panic: 9,
  pattern: 10,
  memory: 11,
  status: 12,
  statusReply: 13,
  readMemory: 14,
  memoryReply: 15,
  realtime: 16
};
var bounds = {
  tempo: [40, 300],
  mode: [0, 3],
  track: [0, 6],
  run: [0, 1],
  sync: [0, 1],
  clock: [0, 1],
  panic: [0, 0],
  status: [0, 0],
  readMemory: [0, 0]
};
function valid(n, min, max) {
  return typeof n === "number" && Number.isInteger(n) && n >= min && n <= max;
}
function checked(n, min, max, what) {
  if (!valid(n, min, max)) throw new RangeError(`Invalid ${what}: expected ${min} through ${max}`);
  return n;
}
function isLa303Patch(value) {
  if (!value || typeof value !== "object") return false;
  const patch = value;
  return LA303_CONTROLS.every((key) => valid(patch[key], 0, key === "waveform" ? 1 : 127));
}
function isLa303Step(value) {
  if (!value || typeof value !== "object") return false;
  const step = value;
  return valid(step.key, 0, 12) && [step.down, step.up, step.slide, step.accent].every((v) => v === void 0 || typeof v === "boolean") && (step.time === void 0 || step.time === "note" || step.time === "tie" || step.time === "rest");
}
function packet(op, data) {
  const result = new Uint8Array(data.length + 6);
  result.set(id);
  result[4] = op;
  result.set(data, 5);
  result[result.length - 1] = 247;
  return result;
}
function la303Op(bytes) {
  return bytes.length >= 6 && bytes[0] === id[0] && bytes[1] === id[1] && bytes[2] === id[2] && bytes[3] === id[3] && bytes[bytes.length - 1] === 247 ? bytes[4] : -1;
}
function la303Control(name, value) {
  const index = LA303_CONTROLS.indexOf(name);
  if (index < 0) throw new RangeError("Unknown LA-303 control");
  return packet(LA303_OP.control, [index, checked(value, 0, name === "waveform" ? 1 : 127, name)]);
}
function la303Patch(patch) {
  if (!isLa303Patch(patch)) throw new RangeError("Invalid LA-303 patch");
  return LA303_CONTROLS.map((key) => la303Control(key, patch[key]));
}
function la303Command(name, value = 0) {
  if (!Object.hasOwn(bounds, name)) throw new RangeError("Unknown LA-303 command");
  const [min, max] = bounds[name];
  checked(value, min, max, name);
  return packet(LA303_OP[name], [value & 127, value >> 7]);
}
function la303Midi(data, channel = 0) {
  const op = data[0];
  if (data.length === 1) return [248, 250, 251, 252].includes(op) ? packet(LA303_OP.realtime, [op & 15, 0]) : null;
  if (op < 128 || op >= 240 || channel && (op & 15) + 1 !== channel) return null;
  if (![8, 9, 11].includes(op >> 4) || data.length !== 3 || data[1] > 127 || data[2] > 127) return null;
  return Uint8Array.from(data);
}
function la303Key(index, down) {
  checked(index, 0, 22, "panel key");
  if (typeof down !== "boolean" && down !== 0 && down !== 1) throw new RangeError("Invalid key pressure");
  return packet(LA303_OP.key, [index, Number(down)]);
}
function la303Pattern(group, section, pattern, steps, triplet = false) {
  checked(group, 0, 3, "group");
  checked(section, 0, 1, "section");
  checked(pattern, 0, 7, "pattern");
  const max = triplet ? 15 : 16;
  if (typeof triplet !== "boolean" || !Array.isArray(steps) || steps.length > max || !Array.from(steps).every(isLa303Step))
    throw new RangeError("Invalid LA-303 pattern");
  const body = new Uint8Array(35);
  body.set([group, section, pattern]);
  const pitches = body.subarray(3, 19), flags = body.subarray(19);
  pitches.fill(15);
  let sustained;
  if (steps[0]?.time === "tie") {
    for (let i = steps.length - 1; i >= 0; --i) {
      const previous = steps[i];
      if (previous.time === "tie") continue;
      if (previous.time !== "rest") sustained = previous;
      break;
    }
  }
  for (let i = 0; i < steps.length; ++i) {
    const step = steps[i];
    if (step.time === "rest") {
      sustained = void 0;
      continue;
    }
    if (step.time !== "tie") sustained = step;
    if (!sustained) continue;
    pitches[i] = sustained.key;
    const slide = sustained.slide || steps[(i + 1) % steps.length].time === "tie";
    flags[i] = Number(!!sustained.down) | Number(!!sustained.up) << 1 | Number(!!sustained.accent) << 2 | Number(!!slide) << 3;
  }
  if (steps.length < max) pitches[steps.length] = 14;
  if (triplet) pitches[15] = 13;
  return packet(LA303_OP.pattern, body);
}
function validLa303Ram(ram) {
  if (ram.length !== LA303_RAM_NIBBLES) return false;
  for (let i = 0; i < ram.length; i++) if (!valid(ram[i], 0, 15)) return false;
  return true;
}
function la303Memory(ram) {
  if (!validLa303Ram(ram)) throw new RangeError("LA-303 battery memory requires 3072 nibbles");
  return packet(LA303_OP.memory, ram);
}
function la303MemoryReply(ram) {
  return packet(LA303_OP.memoryReply, ram);
}
function decodeLa303Memory(bytes) {
  if (la303Op(bytes) !== LA303_OP.memoryReply) return null;
  const data = bytes.subarray(5, -1);
  return validLa303Ram(data) ? data.slice() : null;
}
function la303StatusReply(s) {
  return packet(LA303_OP.statusReply, [
    Number(s.running),
    s.dac,
    Number(s.gate),
    Number(s.accent),
    Number(s.slide),
    s.leds & 127,
    s.leds >>> 7 & 127,
    s.leds >>> 14 & 127,
    s.mode,
    s.track
  ]);
}
function decodeLa303Status(bytes) {
  if (la303Op(bytes) !== LA303_OP.statusReply || bytes.length !== 16) return null;
  const [, , , , , run, dac, gate, accent, slide, lo, mid, hi, mode, track] = bytes;
  if (run > 1 || dac > 63 || gate > 1 || accent > 1 || slide > 1 || mode > 3 || track > 6 || (lo | mid | hi) > 127) return null;
  return { running: !!run, dac, gate: !!gate, accent: !!accent, slide: !!slide, leds: lo | mid << 7 | hi << 14, mode, track };
}

// src/la303/device.ts
function status(board) {
  return {
    running: !!board.la_state(0),
    dac: board.la_state(1),
    gate: !!board.la_state(2),
    accent: !!board.la_state(3),
    slide: !!board.la_state(4),
    leds: board.la_state(5),
    mode: board.la_state(6),
    track: board.la_state(7)
  };
}
function battery(board) {
  const pointer = board.la_ram();
  return new Uint8Array(board.memory.buffer, pointer, LA303_RAM_NIBBLES);
}
function applyPattern(board, bytes) {
  const group = bytes[5], section = bytes[6], pattern = bytes[7];
  if (bytes.length !== 41 || group >= 4 || section >= 2 || pattern >= 8) return;
  const rows = bytes.subarray(8, 40);
  if (rows.some((n) => n > 15)) return;
  const addr = 1024 + 512 * group + 256 * section + 16 * pattern;
  const image = battery(board);
  image.set(rows.subarray(0, 16), addr);
  image.set(rows.subarray(16), addr + 128);
  board.la_set_ram(image.byteOffset, image.length);
}
async function openLa303Device(rate, assets, firmware) {
  if (!Number.isSafeInteger(rate) || rate < 8e3 || rate > 192e3) throw new RangeError("Unsupported LA-303 sample rate");
  if (firmware !== void 0 && (!(firmware instanceof Uint8Array) || firmware.length !== 2048))
    throw new RangeError("LA-303 controller images must contain exactly 2048 bytes");
  const url = new URL("la303_engine.wasm", assets);
  const bytes = url.protocol === "file:" && typeof process !== "undefined" && process.versions.node ? await (await import("node:fs/promises")).readFile(url) : await fetch(url).then((response) => {
    if (!response.ok) throw new Error(`Could not load LA-303 engine (${response.status})`);
    return response.arrayBuffer();
  });
  const wasm = await WebAssembly.instantiate(new Uint8Array(bytes), {});
  let board = wasm.instance.exports;
  board._initialize?.();
  if (!board.la_init(rate)) throw new Error("LA-303 board initialization failed");
  if (firmware) {
    const ptr = board.la_rom_buffer();
    new Uint8Array(board.memory.buffer, ptr, 2048).set(firmware);
    if (!board.la_load_rom()) throw new Error("LA-303 controller rejected the image");
  }
  let pcm;
  let frames = 0;
  let dropped = 0, queued = 0;
  const replies = [];
  function enqueue(p) {
    if (queued + p.length > 1024 * 1024) {
      dropped += p.length;
      return;
    }
    replies.push(p);
    queued += p.length;
  }
  function live() {
    if (!board) throw new Error("LA-303 device is closed");
    return board;
  }
  return {
    render(left, right, offset, count) {
      const c = live();
      if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(count) || count < 0 || offset < 0 || offset + count > Math.min(left.length, right.length))
        throw new RangeError("Invalid stereo render range");
      for (let at = 0; at < count; at += 128) {
        const n = Math.min(128, count - at);
        const ptr = c.la_render(n);
        if (!pcm || pcm.buffer !== c.memory.buffer || pcm.byteOffset !== ptr) pcm = new Float32Array(c.memory.buffer, ptr, 128);
        const block = n === 128 ? pcm : pcm.subarray(0, n);
        left.set(block, offset + at);
        right.set(block, offset + at);
      }
      frames += count;
    },
    midi(bytes2) {
      const c = live();
      if (bytes2[0] !== 240) {
        c.la_midi(bytes2[0], bytes2[1] ?? 0, bytes2[2] ?? 0);
        return;
      }
      const op = la303Op(bytes2);
      if (op === LA303_OP.pattern) {
        applyPattern(c, bytes2);
        return;
      }
      if (op === LA303_OP.memory) {
        const data = bytes2.subarray(5, -1);
        if (validLa303Ram(data)) {
          const image = battery(c);
          image.set(data);
          c.la_set_ram(image.byteOffset, image.length);
        }
        return;
      }
      if (bytes2.length !== 8) return;
      const a = bytes2[5], b = bytes2[6], value = a | b << 7;
      switch (op) {
        case LA303_OP.control:
          if (a < 8 && (a !== 7 || b <= 1)) c.la_control(a, b);
          break;
        case LA303_OP.key:
          if (a <= 22 && b <= 1) c.la_key(a, b);
          break;
        case LA303_OP.tempo:
          if (value >= 40 && value <= 300) c.la_tempo(value);
          break;
        case LA303_OP.mode:
          if (value <= 3) c.la_mode(value);
          break;
        case LA303_OP.track:
          if (value <= 6) c.la_track(value);
          break;
        case LA303_OP.run:
          if (value <= 1) c.la_run(value);
          break;
        case LA303_OP.sync:
          if (value <= 1) c.la_sync(value);
          break;
        case LA303_OP.clock:
          if (value <= 1) c.la_clock(value);
          break;
        case LA303_OP.panic:
          if (value === 0) c.la_panic();
          break;
        case LA303_OP.realtime:
          if ([8, 10, 11, 12].includes(a) && b === 0) c.la_midi(240 | a, 0, 0);
          break;
        case LA303_OP.status:
          if (value === 0) enqueue(la303StatusReply(status(c)));
          break;
        case LA303_OP.readMemory:
          if (value === 0) enqueue(la303MemoryReply(battery(c)));
          break;
      }
    },
    takeMidiOut() {
      live();
      const out = new Uint8Array(queued);
      let offset = 0;
      for (const p of replies) {
        out.set(p, offset);
        offset += p.length;
      }
      queued = 0;
      replies.length = 0;
      return out;
    },
    stats() {
      const c = live();
      return {
        nativeRate: rate,
        outputRate: rate,
        nativeFrames: frames,
        midiOutDroppedBytes: dropped,
        running: c.la_state(0),
        dac: c.la_state(1),
        gate: c.la_state(2),
        accent: c.la_state(3),
        slide: c.la_state(4),
        leds: c.la_state(5),
        mode: c.la_state(6),
        track: c.la_state(7),
        note: c.la_state(8),
        strobes: c.la_state(9),
        boardGate: c.la_state(10),
        boardAccent: c.la_state(11),
        boardSlide: c.la_state(12)
      };
    },
    close() {
      board = void 0;
      pcm = void 0;
      replies.length = 0;
      queued = 0;
    }
  };
}

// src/synth.ts
var VaSynth = class extends FirmwareLive {
  static open(options) {
    if (options.model === "la303") {
      if (options.firmware !== void 0 && (!(options.firmware instanceof Uint8Array) || options.firmware.length !== 2048))
        return Promise.reject(new RangeError("LA-303 controller images must contain exactly 2048 bytes"));
      return super.open({ ...options, firmware: options.firmware ?? new Uint8Array() });
    }
    return super.open(options.model === "ls101" ? { ...options, firmware: new Uint8Array(0) } : options);
  }
  static [Symbol.hasInstance](value) {
    return value instanceof FirmwareLive;
  }
};
var OfflineVaSynth = class _OfflineVaSynth extends FirmwareOffline {
  static async open(options) {
    if (options.model !== "ls101" && options.model !== "la303") return super.open(options);
    const rate = options.sampleRate;
    const preroll = validatePreroll(options.prerollFrames ?? 0, rate);
    const assets = assetURL(options.assetBase);
    const device = options.model === "la303" ? await openLa303Device(rate, assets, options.firmware) : await openLs101Device(rate, assets, preroll);
    const synth = new _OfflineVaSynth(device, preroll, rate);
    try {
      if (options.initialEvents) synth.schedule(options.initialEvents);
      return synth;
    } catch (e) {
      synth.close();
      throw e;
    }
  }
  static [Symbol.hasInstance](value) {
    return value instanceof FirmwareOffline;
  }
};

// src/jl8000/protocol.ts
var sum7 = (bytes) => (128 - bytes.reduce((a, b) => a + b, 0) % 128) % 128;
var seven = (n) => [n >> 21 & 127, n >> 14 & 127, n >> 7 & 127, n & 127];
var address = (a) => a[0] << 21 | a[1] << 14 | a[2] << 7 | a[3];
var dt1 = (at, data) => Uint8Array.of(240, 65, 16, 0, 6, 18, ...seven(at), ...data, sum7([...seven(at), ...data]), 247);
var rq1 = (at, size) => Uint8Array.of(240, 65, 16, 0, 6, 17, ...seven(at), ...seven(size), sum7([...seven(at), ...seven(size)]), 247);
var BLOCKS = {
  common: { at: address([1, 0, 0, 0]), size: 36 },
  upperPart: { at: address([1, 0, 16, 0]), size: 7 },
  lowerPart: { at: address([1, 0, 17, 0]), size: 7 },
  upper: { at: address([1, 0, 64, 0]), size: 239 },
  lower: { at: address([1, 0, 66, 0]), size: 239 }
};
function absorb(into, at, data) {
  let touched = false;
  for (const [name, block] of Object.entries(BLOCKS))
    for (let i = 0; i < data.length; i++) {
      const index = at + i - block.at;
      if (index < 0 || index >= block.size) continue;
      (into[name] ??= Array.from({ length: block.size }, () => -1))[index] = data[i];
      touched = true;
    }
  return touched;
}
function parseDt1(m) {
  if (m.length < 12 || m[0] !== 240 || m[1] !== 65 || m[3] !== 0 || m[4] !== 6 || m[5] !== 18 || m.at(-1) !== 247) return null;
  const body = [...m.subarray(6, -2)];
  if (body.some((b) => b > 127) || sum7(body) !== m.at(-2)) return null;
  return { at: address(body), data: body.slice(4) };
}
function* messages(bytes) {
  for (let i = 0; i < bytes.length; ) {
    const s = bytes[i];
    if (s === 240) {
      const end = bytes.indexOf(247, i);
      if (end < 0) return;
      yield bytes.subarray(i, end + 1);
      i = end + 1;
    } else if (s >= 128 && s < 240) {
      const n = (s & 224) === 192 ? 2 : 3;
      yield bytes.subarray(i, i + n);
      i += n;
    } else {
      i++;
      while (i < bytes.length && bytes[i] < 128) i++;
    }
  }
}
var MATRIX = {
  0: [14, 18, null, 19, 21],
  1: [45, 48, 20, 17, 22, null, null, 42],
  2: [44, 47, 50, 16, 24],
  3: [43, 46, 49, 15, 23],
  8: [30, 31, 32, 25, 26, 27, 28, 39],
  9: [35, 36, 40, 41, 34, 33, 29, 38],
  10: [5, 6, 4, 0, 1, 2, 3, 37],
  11: [7, 8, 9, 10, 11, 12, 13],
  12: [68, 69, 53, 56],
  13: [64, 61, 67, 55, 57],
  14: [63, 60, 66, 54, 52],
  15: [62, 59, 65, 58, 51, null, null, 70]
};
var LED_PLACE = new Map(
  Object.entries(MATRIX).flatMap(([row, leds]) => leds.flatMap((n, bit) => n === null ? [] : [[n, [+row + 8, bit]]]))
);

// src/jl8000/params.ts
var JL8000_PARAMS = [
  { name: "lfo1Waveform", label: "LFO1 Waveform", block: "patch", offset: 16, min: 0, max: 3, default: 0, values: ["TRIANGLE", "SAWTOOTH", "SQUARE", "RANDOM"] },
  { name: "lfo1Rate", label: "LFO1 RATE", block: "patch", offset: 17, min: 0, max: 127, default: 64 },
  { name: "lfo1Fade", label: "LFO1 FADE", block: "patch", offset: 18, min: 0, max: 127, default: 0 },
  { name: "lfo2Rate", label: "LFO2 RATE", block: "patch", offset: 19, min: 0, max: 127, default: 84 },
  { name: "lfo2DepthSelect", label: "LFO2 DEPTH SELECT", block: "patch", offset: 20, min: 0, max: 2, default: 0, values: ["PITCH", "FILTER", "AMP"] },
  { name: "ringModulatorSwitch", label: "RING MODULATOR", block: "patch", offset: 21, min: 0, max: 1, default: 0, values: ["OFF", "ON"] },
  { name: "crossModulationDepth", label: "CROSS MOD DEPTH", block: "patch", offset: 22, min: 0, max: 127, default: 0 },
  { name: "oscillatorBalance", label: "OSC BALANCE", block: "patch", offset: 23, min: 0, max: 127, default: 0 },
  { name: "lfo1AndEnvelopeDestination", label: "LFO1 & ENV DEST", block: "patch", offset: 24, min: 0, max: 2, default: 0, values: ["OSC1+2", "OSC2", "X-MOD"] },
  { name: "oscLfo1Depth", label: "OSC LFO1 DEPTH", block: "patch", offset: 25, min: 0, max: 127, default: 64 },
  { name: "pitchLfo2Depth", label: "PITCH LFO2 DEPTH", block: "patch", offset: 26, min: 0, max: 127, default: 74 },
  { name: "pitchEnvelopeDepth", label: "PITCH ENV DEPTH", block: "patch", offset: 27, min: 0, max: 127, default: 64 },
  { name: "pitchEnvelopeAttackTime", label: "PITCH ENV ATTACK", block: "patch", offset: 28, min: 0, max: 127, default: 0 },
  { name: "pitchEnvelopeDecayTime", label: "PITCH ENV DECAY", block: "patch", offset: 29, min: 0, max: 127, default: 40 },
  { name: "osc1Waveform", label: "OSC WAVEFORM", block: "patch", offset: 30, min: 0, max: 6, default: 0, values: ["SUPER SAW", "TRIANGLE MOD", "NOISE", "FEEDBACK OSC", "SQR (PWM)", "SAW", "TRIANGLE"] },
  { name: "osc1Control1", label: "OSC1 CTRL 1", block: "patch", offset: 31, min: 0, max: 127, default: 30 },
  { name: "osc1Control2", label: "OSC1 CTRL 2", block: "patch", offset: 32, min: 0, max: 127, default: 60 },
  { name: "osc2Waveform", label: "OSC2 WAVEFORM", block: "patch", offset: 33, min: 0, max: 3, default: 1, values: ["SQR (PWM)", "SAW", "TRIANGLE", "NOISE"] },
  { name: "osc2SyncSwitch", label: "OSC2 SYNC", block: "patch", offset: 34, min: 0, max: 1, default: 0, values: ["OFF", "ON"] },
  { name: "osc2Range", label: "OSC2 RANGE", block: "patch", offset: 35, min: 0, max: 50, default: 25 },
  { name: "osc2FineWide", label: "OSC2 FINE WIDE", block: "patch", offset: 36, min: 0, max: 100, default: 50 },
  { name: "osc2Control1", label: "OSC2 CTRL1", block: "patch", offset: 37, min: 0, max: 127, default: 0 },
  { name: "osc2Control2", label: "OSC2 CTRL2", block: "patch", offset: 38, min: 0, max: 127, default: 0 },
  { name: "filterType", label: "FLT TYPE", block: "patch", offset: 39, min: 0, max: 2, default: 2, values: ["HPF", "BPF", "LPF"] },
  { name: "cutoffSlope", label: "CUTOFF SLOPE", block: "patch", offset: 40, min: 0, max: 1, default: 1, values: ["-12dB/oct", "-24dB/oct"] },
  { name: "cutoffFrequency", label: "FLT CUTOFF FREQ", block: "patch", offset: 41, min: 0, max: 127, default: 92 },
  { name: "resonance", label: "FLT RESONANCE", block: "patch", offset: 42, min: 0, max: 127, default: 8 },
  { name: "cutoffFrequencyKeyFollow", label: "FLT KEY FOLLOW", block: "patch", offset: 43, min: 0, max: 127, default: 84 },
  { name: "filterLfo1Depth", label: "FLT LFO1 DEPTH", block: "patch", offset: 44, min: 0, max: 127, default: 64 },
  { name: "filterLfo2Depth", label: "FLT LFO2 DEPTH", block: "patch", offset: 45, min: 0, max: 127, default: 64 },
  { name: "filterEnvelopeDepth", label: "FLT ENV DEPTH", block: "patch", offset: 46, min: 0, max: 127, default: 74 },
  { name: "filterEnvelopeAttackTime", label: "FLT ENV ATTACK", block: "patch", offset: 47, min: 0, max: 127, default: 60 },
  { name: "filterEnvelopeDecayTime", label: "FLT ENV DECAY", block: "patch", offset: 48, min: 0, max: 127, default: 90 },
  { name: "filterEnvelopeSustainLevel", label: "FLT ENV SUSTAIN", block: "patch", offset: 49, min: 0, max: 127, default: 90 },
  { name: "filterEnvelopeReleaseTime", label: "FLT ENV RELEASE", block: "patch", offset: 50, min: 0, max: 127, default: 70 },
  { name: "ampLevel", label: "AMP LEVEL", block: "patch", offset: 51, min: 0, max: 127, default: 96 },
  { name: "ampLfo1Depth", label: "AMP LFO1 DEPTH", block: "patch", offset: 52, min: 0, max: 127, default: 64 },
  { name: "ampLfo2Depth", label: "AMP LFO2 DEPTH", block: "patch", offset: 53, min: 0, max: 127, default: 64 },
  { name: "ampEnvelopeAttackTime", label: "AMP ENV ATTACK", block: "patch", offset: 54, min: 0, max: 127, default: 56 },
  { name: "ampEnvelopeDecayTime", label: "AMP ENV DECAY", block: "patch", offset: 55, min: 0, max: 127, default: 80 },
  { name: "ampEnvelopeSustainLevel", label: "AMP ENV SUSTAIN", block: "patch", offset: 56, min: 0, max: 127, default: 110 },
  { name: "ampEnvelopeReleaseTime", label: "AMP ENV RELEASE", block: "patch", offset: 57, min: 0, max: 127, default: 70 },
  { name: "autoPanManualPanSwitch", label: "LFO1 MOD", block: "patch", offset: 58, min: 0, max: 2, default: 0, values: ["OFF", "AUTO", "MANUAL"] },
  { name: "toneControlBass", label: "TONE CTRL BASS", block: "patch", offset: 59, min: 0, max: 127, default: 108 },
  { name: "toneControlTreble", label: "TONE CTRL TREBLE", block: "patch", offset: 60, min: 0, max: 127, default: 76 },
  { name: "chorusType", label: "CHORUS TYPE", block: "patch", offset: 61, min: 0, max: 11, default: 0, values: ["SUPER CHORUS SLW", "SUPER CHORUS MID", "SUPER CHORUS FST", "SUPER CHORUS CLR", "FLANGER SLOW", "FLANGER DEEP", "FLANGER FAST", "DEEP PHASING SLW", "JET PHASING", "TWISTING", "FREEZE PHASE 1", "FREEZE PHASE 2"] },
  { name: "chorusLevel", label: "CHORUS LEVEL", block: "patch", offset: 62, min: 0, max: 127, default: 50 },
  { name: "delayType", label: "DELAY TYPE", block: "patch", offset: 63, min: 0, max: 4, default: 0, values: ["PANNING L->R", "PANNING R->L", "PANNING SHORT", "MONO SHORT", "MONO LONG"] },
  { name: "delayTime", label: "DELAY TIME", block: "patch", offset: 64, min: 0, max: 127, default: 90 },
  { name: "delayFeedback", label: "DELAY FEEDBACK", block: "patch", offset: 65, min: 0, max: 127, default: 50 },
  { name: "delayLevel", label: "DELAY LEVEL", block: "patch", offset: 66, min: 0, max: 127, default: 30 },
  { name: "bendRangeUp", label: "BEND RANGE UP", block: "patch", offset: 67, min: 0, max: 24, default: 2 },
  { name: "bendRangeDown", label: "BEND RANGE DOWN", block: "patch", offset: 68, min: 0, max: 24, default: 2 },
  { name: "portamentoSwitch", label: "PORTAMENTO", block: "patch", offset: 69, min: 0, max: 1, default: 0, values: ["OFF", "ON"] },
  { name: "portamentoTime", label: "PORTAMENTO TIME", block: "patch", offset: 70, min: 0, max: 127, default: 40 },
  { name: "monoSwitch", label: "MONO", block: "patch", offset: 71, min: 0, max: 1, default: 0, values: ["OFF", "ON"] },
  { name: "legatoSwitch", label: "LEGATO", block: "patch", offset: 72, min: 0, max: 1, default: 0, values: ["OFF", "ON"] },
  { name: "oscillatorShift", label: "OSCILLATOR SHIFT", block: "patch", offset: 73, min: 0, max: 4, default: 2 },
  { name: "keyMode", label: "KEY MODE", block: "common", offset: 16, min: 0, max: 2, default: 1, values: ["SINGLE", "DUAL", "SPLIT"] }
];
function jl8000ParamMessages(p, value) {
  if (p.block === "common") return [dt1(BLOCKS.common.at + p.offset, [value])];
  return [dt1(BLOCKS.upper.at + p.offset, [value]), dt1(BLOCKS.lower.at + p.offset, [value])];
}

// src/la303/overlap.ts
var OVERLAPS = ["retrigger", "slide"];
function createOverlap(mode) {
  const sounding = /* @__PURE__ */ new Map();
  return function route(message) {
    const kind = message[0] & 240, pitch = message[1];
    const on = kind === 144 && message[2] > 0, off = kind === 128 || kind === 144 && message[2] === 0;
    if (!on && !off) return [message];
    if (mode() === "slide") {
      if (on) sounding.set(pitch, message[0]);
      else sounding.delete(pitch);
      return [message];
    }
    if (off) {
      if (!sounding.delete(pitch)) return [];
      return [message];
    }
    const released = [...sounding].map(([held, status2]) => Uint8Array.of(128 | status2 & 15, held, 0));
    sounding.clear();
    sounding.set(pitch, message[0]);
    return [...released, message];
  };
}

// src/virus/protocol.ts
var HEADER = [240, 0, 32, 51, 1];
var DEVICE = 16;
var EDIT = 64;
var PAGE_A = 112;
var PAGE_B = 113;
var NAME_AT = 128 + 112;
var requestSingle = (bank, program) => Uint8Array.of(...HEADER, DEVICE, 48, bank, program, 247);
var paramChange = (page, index, value) => Uint8Array.of(...HEADER, DEVICE, page, EDIT, index, value & 127, 247);
var sum = (bytes, from, to) => {
  let s = 0;
  for (let i = from; i < to; i++) s += bytes[i];
  return s & 127;
};
function parseSingle(m) {
  if (m.length < 9 + 256 + 2 || HEADER.some((b, i) => m[i] !== b) || m[6] !== 16) return null;
  if (m[9 + 256] !== sum(m, 5, 9 + 256)) return null;
  return { bank: m[7], program: m[8], data: Array.from({ length: 256 }, (_, i) => m[9 + i]) };
}
function* messages2(bytes) {
  for (let at = 0; at < bytes.length; ) {
    const status2 = bytes[at];
    if (status2 === 240) {
      const end = bytes.indexOf(247, at);
      if (end < 0) return;
      yield bytes.subarray(at, end + 1);
      at = end + 1;
      continue;
    }
    if (status2 < 128) {
      at++;
      continue;
    }
    const length = (status2 & 240) === 192 || (status2 & 240) === 208 ? 2 : status2 >= 240 ? 1 : 3;
    yield bytes.subarray(at, at + length);
    at += length;
  }
}

// src/virus/param-table.ts
var PARAM_DEFS = [
  { page: "A", index: 5, name: "Portamento Time", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "A", index: 7, name: "Channel Volume", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "A", index: 8, name: "Balance", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "A", index: 10, name: "Panorama", min: 0, max: 127, list: "pan", bipolar: true },
  { page: "A", index: 17, name: "Osc1 Shape", min: 0, max: 127, list: "oscShape", bipolar: true },
  { page: "A", index: 18, name: "Osc1 Pulsewidth", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "A", index: 19, name: "Osc1 Wave Select", min: 0, max: 63, list: "oscWave", bipolar: false },
  { page: "A", index: 20, name: "Osc1 Semitone", min: 16, max: 112, list: "signed", bipolar: true },
  { page: "A", index: 21, name: "Osc1 Keyfollow", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "A", index: 22, name: "Osc2 Shape", min: 0, max: 127, list: "oscShape", bipolar: true },
  { page: "A", index: 23, name: "Osc2 Pulsewidth", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "A", index: 24, name: "Osc2 Wave Select", min: 0, max: 63, list: "oscWave", bipolar: false },
  { page: "A", index: 25, name: "Osc2 Semitone", min: 16, max: 112, list: "signed", bipolar: true },
  { page: "A", index: 26, name: "Osc2 Detune", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "A", index: 27, name: "Osc2 FM Amount", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "A", index: 28, name: "Osc2 Sync", min: 0, max: 1, list: "unsignedZero", bipolar: false },
  { page: "A", index: 29, name: "Osc2 Filt Env Amt", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "A", index: 30, name: "FM Filt Env Amt", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "A", index: 31, name: "Osc2 Keyfollow", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "A", index: 33, name: "Osc Balance", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "A", index: 34, name: "Suboscillator Volume", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "A", index: 35, name: "Suboscillator Shape", min: 0, max: 1, list: "suboscShape", bipolar: false },
  { page: "A", index: 36, name: "Osc Mainvolume", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "A", index: 37, name: "Noise Volume", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "A", index: 38, name: "Ringmodulator Volume", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "A", index: 39, name: "Noise Color", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "A", index: 40, name: "Cutoff", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "A", index: 41, name: "Cutoff2", min: 0, max: 127, list: "unsignedZero", bipolar: true },
  { page: "A", index: 42, name: "Filter1 Resonance", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "A", index: 43, name: "Filter2 Resonance", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "A", index: 44, name: "Filter1 Env Amt", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "A", index: 45, name: "Filter2 Env Amt", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "A", index: 46, name: "Filter1 Keyfollow", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "A", index: 47, name: "Filter2 Keyfollow", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "A", index: 48, name: "Filter Balance", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "A", index: 49, name: "Saturation Curve", min: 0, max: 14, list: "satCurve", bipolar: false },
  { page: "A", index: 51, name: "Filter1 Mode", min: 0, max: 7, list: "filter1Mode", bipolar: false },
  { page: "A", index: 52, name: "Filter2 Mode", min: 0, max: 3, list: "filter2Mode", bipolar: false },
  { page: "A", index: 53, name: "Filter Routing", min: 0, max: 3, list: "filterRouting", bipolar: false },
  { page: "A", index: 54, name: "Filter Env Attack", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "A", index: 55, name: "Filter Env Decay", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "A", index: 56, name: "Filter Env Sustain", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "A", index: 57, name: "Filter Env Sustain Time", min: 0, max: 127, list: "envSustainTime", bipolar: true },
  { page: "A", index: 58, name: "Filter Env Release", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "A", index: 59, name: "Amp Env Attack", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "A", index: 60, name: "Amp Env Decay", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "A", index: 61, name: "Amp Env Sustain", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "A", index: 62, name: "Amp Env Sustain Time", min: 0, max: 127, list: "envSustainTime", bipolar: true },
  { page: "A", index: 63, name: "Amp Env Release", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "A", index: 67, name: "Lfo1 Rate", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "A", index: 68, name: "Lfo1 Shape", min: 0, max: 67, list: "lfoShape", bipolar: false },
  { page: "A", index: 69, name: "Lfo1 Env Mode", min: 0, max: 1, list: "unsignedZero", bipolar: false },
  { page: "A", index: 70, name: "Lfo1 Mode", min: 0, max: 1, list: "lfoMode", bipolar: false },
  { page: "A", index: 71, name: "Lfo1 Symmetry", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "A", index: 72, name: "Lfo1 Keyfollow", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "A", index: 73, name: "Lfo1 Keytrigger", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "A", index: 74, name: "Osc1 Lfo1 Amount", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "A", index: 75, name: "Osc2 Lfo1 Amount", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "A", index: 76, name: "PW Lfo1 Amount", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "A", index: 77, name: "Reso Lfo1 Amount", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "A", index: 78, name: "FiltGain Lfo1 Amount", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "A", index: 79, name: "Lfo2 Rate", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "A", index: 80, name: "Lfo2 Shape", min: 0, max: 67, list: "lfoShape", bipolar: false },
  { page: "A", index: 81, name: "Lfo2 Env Mode", min: 0, max: 1, list: "unsignedZero", bipolar: false },
  { page: "A", index: 82, name: "Lfo2 Mode", min: 0, max: 1, list: "lfoMode", bipolar: false },
  { page: "A", index: 83, name: "Lfo2 Symmetry", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "A", index: 84, name: "Lfo2 Keyfollow", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "A", index: 85, name: "Lfo2 Keytrigger", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "A", index: 86, name: "Shape Lfo2 Amount", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "A", index: 87, name: "FM Lfo2 Amount", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "A", index: 88, name: "Cutoff1 Lfo2 Amount", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "A", index: 89, name: "Cutoff2 Lfo2 Amount", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "A", index: 90, name: "Pan Lfo2 Amount", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "A", index: 91, name: "Patch Volume", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "A", index: 93, name: "Transpose", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "A", index: 94, name: "Key Mode", min: 0, max: 5, list: "keyMode", bipolar: false },
  { page: "A", index: 97, name: "Unison Mode", min: 0, max: 15, list: "unisonMode", bipolar: false },
  { page: "A", index: 98, name: "Unison Detune", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "A", index: 99, name: "Unison Pan Spread", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "A", index: 100, name: "Unison Lfo Phase", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "A", index: 101, name: "Input Mode", min: 0, max: 3, list: "inputMode", bipolar: false },
  { page: "A", index: 102, name: "Input Select", min: 0, max: 8, list: "inputSelect", bipolar: false },
  { page: "A", index: 105, name: "Chorus Mix", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "A", index: 106, name: "Chorus Rate", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "A", index: 107, name: "Chorus Depth", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "A", index: 108, name: "Chorus Delay", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "A", index: 109, name: "Chorus Feedback", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "A", index: 110, name: "Chorus Lfo Shape", min: 0, max: 67, list: "lfoShape", bipolar: false },
  { page: "A", index: 112, name: "Delay/Reverb Mode", min: 0, max: 26, list: "delayReverbMode", bipolar: false },
  { page: "A", index: 113, name: "Effect Send", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "A", index: 114, name: "Delay Time", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "A", index: 115, name: "Delay Feedback", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "A", index: 116, name: "Dly Rate / Rev Decay", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "A", index: 117, name: "Dly Depth", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "A", index: 118, name: "Delay Lfo Shape", min: 0, max: 5, list: "delayLfoShape", bipolar: false },
  { page: "A", index: 119, name: "Delay Color", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "B", index: 1, name: "Arp Mode", min: 0, max: 6, list: "arpMode", bipolar: false },
  { page: "B", index: 2, name: "Arp Pattern Selct", min: 0, max: 63, list: "unsignedOne", bipolar: false },
  { page: "B", index: 3, name: "Arp Octave Range", min: 0, max: 3, list: "unsignedOne", bipolar: false },
  { page: "B", index: 4, name: "Arp Hold Enable", min: 0, max: 1, list: "unsignedZero", bipolar: false },
  { page: "B", index: 5, name: "Arp Note Length", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "B", index: 6, name: "Arp Swing", min: 0, max: 127, list: "arpSwing", bipolar: false },
  { page: "B", index: 7, name: "Lfo3 Rate", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "B", index: 8, name: "Lfo3 Shape", min: 0, max: 67, list: "lfoShape", bipolar: false },
  { page: "B", index: 9, name: "Lfo3 Mode", min: 0, max: 1, list: "lfoMode", bipolar: false },
  { page: "B", index: 10, name: "Lfo3 Keyfollow", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "B", index: 11, name: "Lfo3 Destination", min: 0, max: 5, list: "lfoDest", bipolar: false },
  { page: "B", index: 12, name: "Osc Lfo3 Amount", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "B", index: 13, name: "Lfo3 Fade-In Time", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "B", index: 16, name: "Clock Tempo", min: 0, max: 127, list: "bpm", bipolar: false },
  { page: "B", index: 17, name: "Arp Clock", min: 0, max: 17, list: "arpClock", bipolar: false },
  { page: "B", index: 18, name: "Lfo1 Clock", min: 0, max: 21, list: "musicDivision", bipolar: false },
  { page: "B", index: 19, name: "Lfo2 Clock", min: 0, max: 21, list: "musicDivision", bipolar: false },
  { page: "B", index: 20, name: "Delay Clock", min: 0, max: 16, list: "musicDivision", bipolar: false },
  { page: "B", index: 21, name: "Lfo3 Clock", min: 0, max: 21, list: "musicDivision", bipolar: false },
  { page: "B", index: 25, name: "Control Smooth Mode", min: 0, max: 3, list: "controlSmoothMode", bipolar: false },
  { page: "B", index: 26, name: "Bender Range Up", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "B", index: 27, name: "Bender Range Down", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "B", index: 28, name: "Bender Scale", min: 0, max: 1, list: "linExp", bipolar: false },
  { page: "B", index: 30, name: "Filter1 Env Polarity", min: 0, max: 1, list: "negPos", bipolar: false },
  { page: "B", index: 31, name: "Filter2 Env Polarity", min: 0, max: 1, list: "negPos", bipolar: false },
  { page: "B", index: 32, name: "Filter2 Cutoff Link", min: 0, max: 1, list: "unsignedZero", bipolar: false },
  { page: "B", index: 33, name: "Filter Keytrack Base", min: 0, max: 127, list: "filterKeytrackBase", bipolar: false },
  { page: "B", index: 34, name: "Osc FM Mode", min: 0, max: 12, list: "oscFMMode", bipolar: false },
  { page: "B", index: 35, name: "Osc Init Phase", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "B", index: 36, name: "Punch Intensity", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "B", index: 38, name: "Input Follower Mode", min: 0, max: 9, list: "inputFollowerMode", bipolar: false },
  { page: "B", index: 39, name: "Vocoder Mode", min: 0, max: 12, list: "vocoderMode", bipolar: false },
  { page: "B", index: 41, name: "Osc3 Mode", min: 0, max: 67, list: "osc3Mode", bipolar: false },
  { page: "B", index: 42, name: "Osc3 Volume", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "B", index: 43, name: "Osc3 Semitone", min: 16, max: 112, list: "signed", bipolar: true },
  { page: "B", index: 44, name: "Osc3 Detune", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "B", index: 45, name: "LowEQ Frequency", min: 0, max: 127, list: "unsignedZero", bipolar: true },
  { page: "B", index: 46, name: "HighEQ Frequency", min: 0, max: 127, list: "unsignedZero", bipolar: true },
  { page: "B", index: 47, name: "Osc1 Shape Velocity", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "B", index: 48, name: "Osc2 Shape Velocity", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "B", index: 49, name: "PulseWidth Velocity", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "B", index: 50, name: "Fm Amount Velocity", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "B", index: 51, name: "Soft Knob1 ShortName", min: 0, max: 71, list: "softknobName", bipolar: false },
  { page: "B", index: 52, name: "Soft Knob2 ShortName", min: 0, max: 71, list: "softknobName", bipolar: false },
  { page: "B", index: 54, name: "Flt1 EnvAmt Velocity", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "B", index: 55, name: "Flt2 EnvAmt Velocity", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "B", index: 56, name: "Resonance1 Velocity", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "B", index: 57, name: "Resonance2 Velocity", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "B", index: 58, name: "Second Output Balance", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "B", index: 60, name: "Amp Velocity", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "B", index: 61, name: "Panorama Velocity", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "B", index: 62, name: "Soft Knob-1 Single", min: 0, max: 117, list: "softknobDest", bipolar: false },
  { page: "B", index: 63, name: "Soft Knob-2 Single", min: 0, max: 117, list: "softknobDest", bipolar: false },
  { page: "B", index: 64, name: "Assign1 Source", min: 0, max: 27, list: "modmatrixSource", bipolar: false },
  { page: "B", index: 65, name: "Assign1 Destination", min: 0, max: 122, list: "modmatrixDest", bipolar: false },
  { page: "B", index: 66, name: "Assign1 Amount", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "B", index: 67, name: "Assign2 Source", min: 0, max: 27, list: "modmatrixSource", bipolar: false },
  { page: "B", index: 68, name: "Assign2 Destination1", min: 0, max: 122, list: "modmatrixDest", bipolar: false },
  { page: "B", index: 69, name: "Assign2 Amount1", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "B", index: 70, name: "Assign2 Destination2", min: 0, max: 122, list: "modmatrixDest", bipolar: false },
  { page: "B", index: 71, name: "Assign2 Amount2", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "B", index: 72, name: "Assign3 Source", min: 0, max: 27, list: "modmatrixSource", bipolar: false },
  { page: "B", index: 73, name: "Assign3 Destination1", min: 0, max: 122, list: "modmatrixDest", bipolar: false },
  { page: "B", index: 74, name: "Assign3 Amount1", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "B", index: 75, name: "Assign3 Destination2", min: 0, max: 122, list: "modmatrixDest", bipolar: false },
  { page: "B", index: 76, name: "Assign3 Amount2", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "B", index: 77, name: "Assign3 Destination3", min: 0, max: 122, list: "modmatrixDest", bipolar: false },
  { page: "B", index: 78, name: "Assign3 Amount3", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "B", index: 79, name: "LFO1 Assign Dest", min: 0, max: 122, list: "modmatrixDest", bipolar: false },
  { page: "B", index: 80, name: "LFO1 Assign Amount", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "B", index: 81, name: "LFO2 Assign Dest", min: 0, max: 122, list: "modmatrixDest", bipolar: false },
  { page: "B", index: 82, name: "LFO2 Assign Amount", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "B", index: 84, name: "Phaser Mode", min: 0, max: 6, list: "phaserMode", bipolar: false },
  { page: "B", index: 85, name: "Phaser Mix", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "B", index: 86, name: "Phaser Rate", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "B", index: 87, name: "Phaser Depth", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "B", index: 88, name: "Phaser Frequency", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "B", index: 89, name: "Phaser Feedback", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "B", index: 90, name: "Phaser Spread", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "B", index: 92, name: "MidEQ Gain", min: 0, max: 127, list: "unsignedZero", bipolar: true },
  { page: "B", index: 93, name: "MidEQ Frequency", min: 0, max: 127, list: "unsignedZero", bipolar: true },
  { page: "B", index: 94, name: "MidEQ Q-Factor", min: 0, max: 127, list: "unsignedZero", bipolar: true },
  { page: "B", index: 95, name: "LowEQ Gain", min: 0, max: 127, list: "unsignedZero", bipolar: true },
  { page: "B", index: 96, name: "HighEQ Gain", min: 0, max: 127, list: "unsignedZero", bipolar: true },
  { page: "B", index: 97, name: "Bass Intensity", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "B", index: 98, name: "Bass Tune", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "B", index: 99, name: "Input Ringmodulator", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "B", index: 100, name: "Distortion Curve", min: 0, max: 11, list: "distCurve", bipolar: false },
  { page: "B", index: 101, name: "Distortion Intensity", min: 0, max: 127, list: "unsignedZero", bipolar: false },
  { page: "B", index: 103, name: "Assign 4 Source", min: 0, max: 27, list: "modmatrixSource", bipolar: false },
  { page: "B", index: 104, name: "Assign 4 Destination", min: 0, max: 122, list: "modmatrixDest", bipolar: false },
  { page: "B", index: 105, name: "Assign 4 Amount", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "B", index: 106, name: "Assign 5 Source", min: 0, max: 27, list: "modmatrixSource", bipolar: false },
  { page: "B", index: 107, name: "Assign 5 Destination", min: 0, max: 122, list: "modmatrixDest", bipolar: false },
  { page: "B", index: 108, name: "Assign 5 Amount", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "B", index: 109, name: "Assign 6 Source", min: 0, max: 27, list: "modmatrixSource", bipolar: false },
  { page: "B", index: 110, name: "Assign 6 Destination", min: 0, max: 122, list: "modmatrixDest", bipolar: false },
  { page: "B", index: 111, name: "Assign 6 Amount", min: 0, max: 127, list: "signed", bipolar: true },
  { page: "B", index: 122, name: "Filter Select", min: 0, max: 2, list: "filterSelect", bipolar: false },
  { page: "B", index: 123, name: "Category1", min: 0, max: 16, list: "category", bipolar: false },
  { page: "B", index: 124, name: "Category2", min: 0, max: 16, list: "category", bipolar: false }
];
var VALUE_LISTS = {
  arpClock: ["", "1/128", "1/64", "1/32", "1/16", "1/8", "1/4", "3/128", "3/64", "3/32", "3/16", "1/48", "1/24", "1/12", "1/6", "1/3", "3/8", "1/2"],
  arpMode: ["Off", "Up", "Down", "Up&Down", "As Played", "Random", "Chord"],
  arpSwing: ["50%", "50%", "50%", "51%", "51%", "51%", "51%", "51%", "52%", "52%", "52%", "52%", "52%", "53%", "53%", "53%", "53%", "53%", "54%", "54%", "54%", "54%", "54%", "55%", "55%", "55%", "55%", "55%", "56%", "56%", "56%", "56%", "56%", "56%", "57%", "57%", "57%", "57%", "57%", "58%", "58%", "58%", "58%", "58%", "59%", "59%", "59%", "59%", "59%", "60%", "60%", "60%", "60%", "60%", "61%", "61%", "61%", "61%", "61%", "62%", "62%", "62%", "62%", "62%", "63%", "63%", "63%", "63%", "63%", "64%", "64%", "64%", "64%", "64%", "65%", "65%", "65%", "65%", "65%", "66%", "66%", "66%", "66%", "66%", "67%", "67%", "67%", "67%", "67%", "68%", "68%", "68%", "68%", "68%", "69%", "69%", "69%", "69%", "69%", "69%", "70%", "70%", "70%", "70%", "70%", "71%", "71%", "71%", "71%", "71%", "72%", "72%", "72%", "72%", "72%", "73%", "73%", "73%", "73%", "73%", "74%", "74%", "74%", "74%", "74%", "75%", "75%", "75%"],
  bpm: ["63 BPM", "64 BPM", "65 BPM", "66 BPM", "67 BPM", "68 BPM", "69 BPM", "70 BPM", "71 BPM", "72 BPM", "73 BPM", "74 BPM", "75 BPM", "76 BPM", "77 BPM", "78 BPM", "79 BPM", "80 BPM", "81 BPM", "82 BPM", "83 BPM", "84 BPM", "85 BPM", "86 BPM", "87 BPM", "88 BPM", "89 BPM", "90 BPM", "91 BPM", "92 BPM", "93 BPM", "94 BPM", "95 BPM", "96 BPM", "97 BPM", "98 BPM", "99 BPM", "100 BPM", "101 BPM", "102 BPM", "103 BPM", "104 BPM", "105 BPM", "106 BPM", "107 BPM", "108 BPM", "109 BPM", "110 BPM", "111 BPM", "112 BPM", "113 BPM", "114 BPM", "115 BPM", "116 BPM", "117 BPM", "118 BPM", "119 BPM", "120 BPM", "121 BPM", "122 BPM", "123 BPM", "124 BPM", "125 BPM", "126 BPM", "127 BPM", "128 BPM", "129 BPM", "130 BPM", "131 BPM", "132 BPM", "133 BPM", "134 BPM", "135 BPM", "136 BPM", "137 BPM", "138 BPM", "139 BPM", "140 BPM", "141 BPM", "142 BPM", "143 BPM", "144 BPM", "145 BPM", "146 BPM", "147 BPM", "148 BPM", "149 BPM", "150 BPM", "151 BPM", "152 BPM", "153 BPM", "154 BPM", "155 BPM", "156 BPM", "157 BPM", "158 BPM", "159 BPM", "160 BPM", "161 BPM", "162 BPM", "163 BPM", "164 BPM", "165 BPM", "166 BPM", "167 BPM", "168 BPM", "169 BPM", "170 BPM", "171 BPM", "172 BPM", "173 BPM", "174 BPM", "175 BPM", "176 BPM", "177 BPM", "178 BPM", "179 BPM", "180 BPM", "181 BPM", "182 BPM", "183 BPM", "184 BPM", "185 BPM", "186 BPM", "187 BPM", "188 BPM", "189 BPM", "190"],
  category: ["--", "Lead", "Bass", "Pad", "Decay", "Pluck", "Acid", "Classic", "Arpeggiator", "Effects", "Drums", "Percussion", "Input", "Vocoder", "Favourite 1", "Favourite 2", "Favourite 3", "Organ", "Piano", "String", "FM", "Digital", "Atomizer"],
  controlSmoothMode: ["Off", "On", "Auto", "Note"],
  delayLfoShape: ["Sine", "Triangle", "Saw", "Square", "S&H", "S&G"],
  delayReverbMode: ["Off", "Delay", "Reverb", "Reverb + Feedback 1", "Reverb + Feedback 2", "Delay2:1", "Delay4:3", "Delay4:1", "Delay8:7", "Pattern1+1", "Pattern2+1", "Pattern3+1", "Pattern4+1", "Pattern5+1", "Pattern2+3", "Pattern2+5", "Pattern3+2", "Pattern3+3", "Pattern3+4", "Pattern3+5", "Pattern4+3", "Pattern4+5", "Pattern5+2", "Pattern5+3", "Pattern5+4", "Pattern5+5", "Pattern X+Y"],
  distCurve: ["Off", "Light", "Soft", "Middle", "Hard", "Digital", "Shaper", "Rectifier", "BitReducer", "RateReducer", "LowPass", "HighPass"],
  envSustainTime: ["Infinite", "-63", "-62", "-61", "-60", "-59", "-58", "-57", "-56", "-55", "-54", "-53", "-52", "-51", "-50", "-49", "-48", "-47", "-46", "-45", "-44", "-43", "-42", "-41", "-40", "-39", "-38", "-37", "-36", "-35", "-34", "-33", "-32", "-31", "-30", "-29", "-28", "-27", "-26", "-25", "-24", "-23", "-22", "-21", "-20", "-19", "-18", "-17", "-16", "-15", "-14", "-13", "-12", "-11", "-10", "-9", "-8", "-7", "-6", "-5", "-4", "-3", "-2", "-1", "Fall", "+1", "+2", "+3", "+4", "+5", "+6", "+7", "+8", "+9", "+10", "+11", "+12", "+13", "+14", "+15", "+16", "+17", "+18", "+19", "+20", "+21", "+22", "+23", "+24", "+25", "+26", "+27", "+28", "+29", "+30", "+31", "+32", "+33", "+34", "+35", "+36", "+37", "+38", "+39", "+40", "+41", "+42", "+43", "+44", "+45", "+46", "+47", "+48", "+49", "+50", "+51", "+52", "+53", "+54", "+55", "+56", "+57", "+58", "+59", "+60", "+61", "+62", "Rise"],
  filter1Mode: ["LowPass", "HighPass", "BandPass", "BandStop", "Analog 1P", "Analog 2P", "Analog 3P", "Analog 4P"],
  filter2Mode: ["LowPass", "HighPass", "BandPass", "BandStop"],
  filterKeytrackBase: ["C-2", "C#-2", "D-2", "D#-2", "E-2", "F-2", "F#-2", "G-2", "G#-2", "A-2", "A#-2", "B-2", "C-1", "C#-1", "D-1", "D#-1", "E-1", "F-1", "F#-1", "G-1", "G#-1", "A-1", "A#-1", "B-1", "C0", "C#0", "D0", "D#0", "E0", "F0", "F#0", "G0", "G#0", "A0", "A#0", "B0", "C1", "C#1", "D1", "D#1", "E1", "F1", "F#1", "G1", "G#1", "A1", "A#1", "B1", "C2", "C#2", "D2", "D#2", "E2", "F2", "F#2", "G2", "G#2", "A2", "A#2", "B2", "C3", "C#3", "D3", "D#3", "E3", "F3", "F#3", "G3", "G#3", "A3", "A#3", "B3", "C4", "C#4", "D4", "D#4", "E4", "F4", "F#4", "G4", "G#4", "A4", "A#4", "B4", "C5", "C#5", "D5", "D#5", "E5", "F5", "F#5", "G5", "G#5", "A5", "A#5", "B5", "C6", "C#6", "D6", "D#6", "E6", "F6", "F#6", "G6", "G#6", "A6", "A#6", "B6", "C7", "C#7", "D7", "D#7", "E7", "F7", "F#7", "G7", "G#7", "A7", "A#7", "B7", "C8", "C#8", "D8", "D#8", "E8", "F8", "F#8", "G8"],
  filterRouting: ["Serial 4", "Serial 6", "Parallel 4", "Split"],
  filterSelect: ["Filter 1", "Filter 2", "Filter 1+2"],
  inputFollowerMode: ["Off", "In L", "In L+R", "In R", "Aux1 L", "Aux1 L+R", "Aux1 R", "Aux2 L", "Aux2 L+R", "Aux2 R"],
  inputMode: ["Off", "Dynamic", "Static", "To Effects"],
  inputSelect: ["IN L", "IN L+R", "IN R", "AUX 1 L", "AUX 1 L+R", "AUX 1 R", "AUX 2 L", "AUX 2 L+R", "AUX 2 R"],
  keyMode: ["Poly", "Mono 1", "Mono 2", "Mono 3", "Mono 4", "Hold"],
  lfoDest: ["Osc1", "Osc1+2", "Osc2", "PW1", "PW1+2", "PW2"],
  lfoMode: ["Poly", "Mono"],
  lfoShape: ["Sine", "Triangle", "Saw", "Square", "S&H", "S&G", "Wave 3", "Wave 4", "Wave 5", "Wave 6", "Wave 7", "Wave 8", "Wave 9", "Wave 10", "Wave 11", "Wave 12", "Wave 13", "Wave 14", "Wave 15", "Wave 16", "Wave 17", "Wave 18", "Wave 19", "Wave 20", "Wave 21", "Wave 22", "Wave 23", "Wave 24", "Wave 25", "Wave 26", "Wave 27", "Wave 28", "Wave 29", "Wave 30", "Wave 31", "Wave 32", "Wave 33", "Wave 34", "Wave 35", "Wave 36", "Wave 37", "Wave 38", "Wave 39", "Wave 40", "Wave 41", "Wave 42", "Wave 43", "Wave 44", "Wave 45", "Wave 46", "Wave 47", "Wave 48", "Wave 49", "Wave 50", "Wave 51", "Wave 52", "Wave 53", "Wave 54", "Wave 55", "Wave 56", "Wave 57", "Wave 58", "Wave 59", "Wave 60", "Wave 61", "Wave 62", "Wave 63", "Wave 64"],
  linExp: ["Linear", "Exponential"],
  modmatrixDest: ["Off", "PatchVol", "ChannelVol", "Panorama", "Transpose", "Portamento", "Osc1Shape", "Osc1PlsWdh", "Osc1WavSel", "Osc1Pitch", "Osc1Keyflw", "Osc2Shape", "Osc2PlsWdh", "Osc2WavSel", "Osc2Pitch", "Osc2Detune", "Osc2FmAmt", "Osc2EnvAmt", "FmEnvAmt", "Osc2Keyflw", "OscBalance", "SubOscVol", "OscMainVol", "NoiseVol", "Cutoff", "Cutoff2", "Filt1Reso", "Filt2Reso", "Flt1EnvAmt", "Flt2EnvAmt", "Flt1Keyflw", "Flt2Keyflw", "FltBalance", "FltAttack", "FltDecay", "FltSustain", "FltSusTime", "FltRelease", "AmpAttack", "AmpDecay", "AmpSustain", "AmpSusTime", "AmpRelease", "Lfo1Rate", "Lfo1Cont", "Lfo1>Osc1", "Lfo1>Osc2", "Lfo1>PlsWd", "Lfo1>Reso", "Lfo1>FltGn", "Lfo2Rate", "Lfo2Cont", "Lfo2>Shape", "Lfo2>Fm", "Lfo2>Cut1", "Lfo2>Cut2", "Lfo2>Pan", "Lfo3Rate", "Lfo3OscAmt", "UniDetune", "UniSpread", "UniLfoPhs", "ChorusMix", "ChorusRate", "ChorusDpth", "ChorusDly", "ChorusFeed", "EffectSend", "DelayTime", "DelayFeed", "DelayRate", "DelayDepth", "Osc1ShpVel", "Osc2ShpVel", "PlsWhdVel", "FmAmtVel", "Flt1EnvVel", "Flt2EnvVel", "Reso1Vel", "Reso2Vel", "AmpVel", "PanVel", "Ass1Amt1", "Ass2Amt1", "Ass2Amt2", "Ass3Amt1", "Ass3Amt2", "Ass3Amt3", "OscInitPhs", "PunchInt", "RingMod", "NoiseColor", "DelayColor", "ABoostInt", "ABoostTune", "DistInt", "RingmodMix", "Osc3Volume", "Osc3Semi", "Osc3Detune", "Lfo1AssAmt", "Lfo2AssAmt", "PhaserMix", "PhaserRate", "PhaserDept", "PhaserFreq", "PhaserFdbk", "PhaserSprd", "RevbDecay", "RevDamping", "RevbColor", "RevPredely", "RevFeedbck", "SecBalance", "ArpNoteLen", "ArpSwing", "ArpPattern", "EqMidGain", "EqMidFreq", "EqMidQFactor", "Assign4Amt", "Assign5Amt", "Assign6Amt"],
  modmatrixSource: ["Off", "PitchBnd", "ChanPres", "ModWheel", "Breath", "Contr 3", "Foot", "Data", "Balance", "Contr 9", "Express", "Contr 12", "Contr 13", "Contr 14", "Contr 15", "Contr 16", "HoldPed", "PortaSw", "SostPed", "AmpEnv", "FiltEnv", "Lfo 1", "Lfo 2", "Lfo 3", "VeloOn", "VeloOff", "KeyFlw", "Random"],
  musicDivision: ["Off", "1/64", "1/32", "1/16", "1/8", "1/4", "1/2", "3/64", "3/32", "3/16", "3/8", "1/24", "1/12", "1/6", "1/3", "2/3", "3/4", "1/1", "2/1", "4/1", "8/1", "16/1"],
  negPos: ["Negative", "Positive"],
  osc3Mode: ["Off", "Slave", "Saw", "Pulse", "Sine", "Triangle", "Wave 3", "Wave 4", "Wave 5", "Wave 6", "Wave 7", "Wave 8", "Wave 9", "Wave 10", "Wave 11", "Wave 12", "Wave 13", "Wave 14", "Wave 15", "Wave 16", "Wave 17", "Wave 18", "Wave 19", "Wave 20", "Wave 21", "Wave 22", "Wave 23", "Wave 24", "Wave 25", "Wave 26", "Wave 27", "Wave 28", "Wave 29", "Wave 30", "Wave 31", "Wave 32", "Wave 33", "Wave 34", "Wave 35", "Wave 36", "Wave 37", "Wave 38", "Wave 39", "Wave 40", "Wave 41", "Wave 42", "Wave 43", "Wave 44", "Wave 45", "Wave 46", "Wave 47", "Wave 48", "Wave 49", "Wave 50", "Wave 51", "Wave 52", "Wave 53", "Wave 54", "Wave 55", "Wave 56", "Wave 57", "Wave 58", "Wave 59", "Wave 60", "Wave 61", "Wave 62", "Wave 63", "Wave 64"],
  oscFMMode: ["Pos-Tri", "Tri", "Wave", "Noise", "In L", "In L+R", "In R", "Aux1 L", "Aux1 L+R", "Aux1 R", "Aux2 L", "Aux2 L+R", "Aux2 R"],
  oscShape: ["Wave", "-63", "-62", "-61", "-60", "-59", "-58", "-57", "-56", "-55", "-54", "-53", "-52", "-51", "-50", "-49", "-48", "-47", "-46", "-45", "-44", "-43", "-42", "-41", "-40", "-39", "-38", "-37", "-36", "-35", "-34", "-33", "-32", "-31", "-30", "-29", "-28", "-27", "-26", "-25", "-24", "-23", "-22", "-21", "-20", "-19", "-18", "-17", "-16", "-15", "-14", "-13", "-12", "-11", "-10", "-9", "-8", "-7", "-6", "-5", "-4", "-3", "-2", "-1", "Saw", "+1", "+2", "+3", "+4", "+5", "+6", "+7", "+8", "+9", "+10", "+11", "+12", "+13", "+14", "+15", "+16", "+17", "+18", "+19", "+20", "+21", "+22", "+23", "+24", "+25", "+26", "+27", "+28", "+29", "+30", "+31", "+32", "+33", "+34", "+35", "+36", "+37", "+38", "+39", "+40", "+41", "+42", "+43", "+44", "+45", "+46", "+47", "+48", "+49", "+50", "+51", "+52", "+53", "+54", "+55", "+56", "+57", "+58", "+59", "+60", "+61", "+62", "Pulse"],
  oscWave: ["Sine", "Triangle", "Wave 3", "Wave 4", "Wave 5", "Wave 6", "Wave 7", "Wave 8", "Wave 9", "Wave 10", "Wave 11", "Wave 12", "Wave 13", "Wave 14", "Wave 15", "Wave 16", "Wave 17", "Wave 18", "Wave 19", "Wave 20", "Wave 21", "Wave 22", "Wave 23", "Wave 24", "Wave 25", "Wave 26", "Wave 27", "Wave 28", "Wave 29", "Wave 30", "Wave 31", "Wave 32", "Wave 33", "Wave 34", "Wave 35", "Wave 36", "Wave 37", "Wave 38", "Wave 39", "Wave 40", "Wave 41", "Wave 42", "Wave 43", "Wave 44", "Wave 45", "Wave 46", "Wave 47", "Wave 48", "Wave 49", "Wave 50", "Wave 51", "Wave 52", "Wave 53", "Wave 54", "Wave 55", "Wave 56", "Wave 57", "Wave 58", "Wave 59", "Wave 60", "Wave 61", "Wave 62", "Wave 63", "Wave 64", "Wave 65", "Wave 66", "Wave 67", "Wave 68", "Wave 69", "Wave 70", "Wave 71", "Wave 72", "Wave 73", "Wave 74", "Wave 75", "Wave 76", "Wave 77", "Wave 78", "Wave 79", "Wave 80", "Wave 81", "Wave 82", "Wave 83", "Wave 84", "Wave 85", "Wave 86", "Wave 87", "Wave 88", "Wave 89", "Wave 90", "Wave 91", "Wave 92", "Wave 93", "Wave 94", "Wave 95", "Wave 96", "Wave 97", "Wave 98", "Wave 99", "Wave 100", "Wave 101", "Wave 102", "Wave 103", "Wave 104", "Wave 105", "Wave 106", "Wave 107", "Wave 108", "Wave 109", "Wave 110", "Wave 111", "Wave 112", "Wave 113", "Wave 114", "Wave 115", "Wave 116", "Wave 117", "Wave 118", "Wave 119", "Wave 120", "Wave 121", "Wave 122", "Wave 123", "Wave 124", "Wave 125", "Wave 126", "Wave 127", "Wave 128"],
  pan: ["Left", "-63", "-62", "-61", "-60", "-59", "-58", "-57", "-56", "-55", "-54", "-53", "-52", "-51", "-50", "-49", "-48", "-47", "-46", "-45", "-44", "-43", "-42", "-41", "-40", "-39", "-38", "-37", "-36", "-35", "-34", "-33", "-32", "-31", "-30", "-29", "-28", "-27", "-26", "-25", "-24", "-23", "-22", "-21", "-20", "-19", "-18", "-17", "-16", "-15", "-14", "-13", "-12", "-11", "-10", "-9", "-8", "-7", "-6", "-5", "-4", "-3", "-2", "-1", "Center", "+1", "+2", "+3", "+4", "+5", "+6", "+7", "+8", "+9", "+10", "+11", "+12", "+13", "+14", "+15", "+16", "+17", "+18", "+19", "+20", "+21", "+22", "+23", "+24", "+25", "+26", "+27", "+28", "+29", "+30", "+31", "+32", "+33", "+34", "+35", "+36", "+37", "+38", "+39", "+40", "+41", "+42", "+43", "+44", "+45", "+46", "+47", "+48", "+49", "+50", "+51", "+52", "+53", "+54", "+55", "+56", "+57", "+58", "+59", "+60", "+61", "+62", "Right"],
  phaserMode: ["", "1 Stage", "2 Stages", "3 Stages", "4 Stages", "5 Stages", "6 Stages"],
  satCurve: ["Off", "Light", "Soft", "Middle", "Hard", "Digital", "Shaper", "Rectifier", "BitReducer", "RateReducer", "Rate+Flw", "LowPass", "Low+Flw", "HighPass", "High+Flw"],
  softknobDest: ["Off", "ModWheel", "Breath", "Contr3", "Foot", "Data", "Balance", "Contr9", "Expression", "Contr12", "Contr13", "Contr14", "Contr15", "Contr16", "PatchVolume", "ChannelVolume", "Panorama", "Transpose", "Portamento", "UnisonDetune", "UnisonPanSprd", "UnisoLfoPhase", "ChorusMix", "ChorusRate", "ChorusDepth", "ChorusDelay", "ChorusFeedback", "EffectSend", "DelayTime(ms)", "DelayFeedback", "DelayRate", "DelayDepth", "Osc1WavSelect", "Osc1PulseWidth", "Osc1Semitone", "Osc1Keyfollow", "Osc2WavSelect", "Os2PulseWidth", "Osc2EnvAmount", "FmEnvAmount", "Osc2Keyfollow", "NoiseVolume", "Filt1Resonance", "Filt2Resonance", "Filt1EnvAmount", "Filt2EnvAmount", "Filt1Keyfollow", "Filt2Keyfollow", "Lfo1Symmetry", "Lfo1>Osc1", "Lfo1>Osc2", "Lfo1>PulsWidth", "Lfo1>Resonance", "Lfo1>FiltGain", "Lfo2Symmetry", "Lfo2>Shape", "Lfo2>FmAmount", "Lfo2>Cutoff1", "Lfo2>Cutoff2", "Lfo2>Panorama", "Lfo3Rate", "Lfo3OscAmount", "Osc1ShapeVel", "Osc2ShapeVel", "PulsWidthVel", "FmAmountVel", "Filt1EnvVel", "Filt2EnvVel", "Resonance1Vel", "Resonance2Vel", "AmplifierVel", "PanoramaVel", "Assign1Amt1", "Assign2Amt1", "Assign2Amt2", "Assign3Amt1", "Assign3Amt2", "Assign3Amt3", "ClockTempo", "InputThru", "OscInitPhase", "PunchIntensity", "Ringmodulator", "NoiseColor", "DelayColor", "AnalogBoostInt", "AnalogBstTune", "DistortionInt", "RingModMix", "Osc3Volume", "Osc3Semitone", "Osc3Detune", "Lfo1AssignAmt", "Lfo2AssignAmt", "PhaserMix", "PhaserRate", "PhaserDepth", "PhaserFrequency", "PhaserFeedback", "PhaserSpread", "RevDecayTime", "ReverbDamping", "ReverbColor", "ReverbFeedback", "SecondBalance", "ArpMode", "ArpPattern", "ArpClock", "ArpNoteLength", "ArpSwing", "ArpOctaves", "ArpHold", "EqMidGain", "EqMidFreq", "EqMidQFactor", "Assign4Amt", "Assign5Amt", "Assign6Amt"],
  softknobName: ["~Para", "+3rds", "+4ths", "+5ths", "+7ths", "+Octave", "Vendor", "ArpMode", "ArpOct", "Attack", "Balance", "Chorus", "Cutoff", "Decay", "Delay", "Depth", "Destroy", "Detune", "Disolve", "Distort", "Dive", "Effects", "Elevate", "Energy", "EqHigh", "EqLow", "EqMid", "Fast", "Fear", "Filter", "FM", "Glide", "Hold", "Hype", "Infect", "Length", "Mix", "Morph", "Mutate", "Noise", "Open", "Orbit", "Pan", "Phaser", "Phatter", "Pitch", "Pulsate", "Push", "PWM", "Rate", "Release", "Reso", "Reverb", "Scream", "Shape", "Sharpen", "Slow", "Soften", "Speed", "SubOsc", "Sustain", "Sweep", "Swing", "Tempo", "Thinner", "Tone", "Tremolo", "Vibrato", "WahWah", "Warmth", "Warp", "Width"],
  suboscShape: ["Square", "Triangle"],
  unisonMode: ["Off", "Twin", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12", "13", "14", "15", "16"],
  vocoderMode: ["Off", "Oscillator", "Osc Hold", "Noise", "In L", "In L+R", "In R", "Aux1 L", "Aux1 L+R", "Aux1 R", "Aux2 L", "Aux2 L+R", "Aux2 R"]
};

// src/virus/params.ts
var identifier = (label) => label.split(/[^A-Za-z0-9]+/).filter(Boolean).map((w, i) => i ? w[0].toUpperCase() + w.slice(1) : w.toLowerCase()).join("");
var VIRUS_PARAMS = PARAM_DEFS.map((def) => {
  const list = VALUE_LISTS[def.list];
  const values = def.min === 0 && list && list.length > def.max ? list.slice(0, def.max + 1) : void 0;
  const neutral = def.bipolar ? Math.min(def.max, Math.max(def.min, 64)) : def.min;
  return { name: identifier(def.name), label: def.name, min: def.min, max: def.max, default: neutral, ...values ? { values } : {}, def };
});
var virusOffset = (def) => (def.page === "A" ? 0 : 128) + def.index;
var virusParamMessages = (p, value) => [paramChange(p.def.page === "A" ? PAGE_A : PAGE_B, p.def.index, value)];

// src/instrument.ts
var plain = ({ name, label, min, max, default: d, values }) => ({ name, label, min, max, default: d, ...values ? { values } : {} });
var LS101_PARAMS = LS101_KEYS.map((key) => {
  const p = LS101_PANEL[key], n = p.choices.length;
  return { name: key, label: `${p.group} ${p.label.toLowerCase()}`, min: 0, max: n ? n - 1 : 127, default: p.initial, ...n ? { values: p.choices } : {} };
});
var LS101_CC = new Map(LS101_KEYS.map((key) => [LS101_PANEL[key].cc, key]));
var LA303_DEFAULTS = { tune: 64, cutoff: 64, resonance: 64, envMod: 64, decay: 64, accent: 64, volume: 89, waveform: 0 };
var LA303_LABELS = { tune: "Tuning", cutoff: "Cut off freq", resonance: "Resonance", envMod: "Env mod", decay: "Decay", accent: "Accent", volume: "Volume", waveform: "Waveform" };
var LA303_PARAMS = LA303_CONTROLS.map((name) => ({
  name,
  label: LA303_LABELS[name],
  min: 0,
  max: name === "waveform" ? 1 : 127,
  default: LA303_DEFAULTS[name],
  ...name === "waveform" ? { values: ["saw", "square"] } : {}
}));
var LA303_CC = /* @__PURE__ */ new Map([[104, "tune"], [74, "cutoff"], [71, "resonance"], [12, "envMod"], [13, "decay"], [75, "decay"], [16, "accent"], [7, "volume"], [11, "volume"]]);
var channelMessage = (message) => message;
var MODELS = {
  jp8000: {
    label: "defuss JL8000",
    firmware: "bundled",
    params: JL8000_PARAMS.map(plain),
    applyDefaults: false,
    prerollSeconds: 2,
    encode: (name, value) => jl8000ParamMessages(JL8000_PARAMS.find((p) => p.name === name), value),
    // VERIFIED: vendor/gearmulator's MIDI input drops every byte F1-FF outside SysEx (.vae/MEMORY.md).
    realtime: () => null,
    channel: channelMessage,
    reader: () => {
      const read = {};
      return {
        requests: [rq1(BLOCKS.upper.at, 74), rq1(BLOCKS.common.at, 17)],
        take(bytes) {
          for (const m of messages(bytes)) {
            const d = parseDt1(m);
            if (d) absorb(read, d.at, d.data);
          }
        },
        result() {
          const out = {};
          for (const p of JL8000_PARAMS) {
            const v = (p.block === "patch" ? read.upper : read.common)?.[p.offset];
            if (v === void 0 || v < 0) return null;
            out[p.name] = v;
          }
          return out;
        }
      };
    }
  },
  // VERIFIED (offline probes 2026-12-12): a note at frame 0 after open is lost, one at 0.1 s sounds, and a parameter
  // change from 0.1 s on changes the sound. A change sent before the first edit-buffer request never shows in a read,
  // the first or a later one; changes after it do, even ones sent in the same block as the request. So the facade boots
  // 0.25 s and asks for a read at open, before it sets anything.
  "virus-b": {
    label: "defuss Vaccine B",
    firmware: "required",
    params: VIRUS_PARAMS.map(plain),
    applyDefaults: false,
    prerollSeconds: 0.25,
    primeRead: true,
    encode: (name, value) => virusParamMessages(VIRUS_PARAMS.find((p) => p.name === name), value),
    realtime: () => null,
    channel: channelMessage,
    reader: () => {
      let data = null;
      return {
        requests: [requestSingle(0, EDIT)],
        take(bytes) {
          for (const m of messages2(bytes)) {
            const single = parseSingle(m);
            if (single && single.bank === 0 && single.program === EDIT) data = single.data;
          }
        },
        result: () => data ? Object.fromEntries(VIRUS_PARAMS.map((p) => [p.name, data[virusOffset(p.def)]])) : null
      };
    }
  },
  ls101: {
    label: "defuss LS-101",
    firmware: "bundled",
    params: LS101_PARAMS,
    applyDefaults: true,
    prerollSeconds: 0,
    encode: (name, value) => [ls101Control(name, value)],
    realtime: (data) => ls101Midi(data),
    channel: (message) => ls101Midi(message),
    controller(cc, value) {
      const key = LS101_CC.get(cc);
      if (!key) return null;
      const n = LS101_PANEL[key].choices.length;
      return [key, n ? Math.round(value * (n - 1) / 127) : value];
    }
  },
  la303: {
    label: "defuss LA-303",
    firmware: "bundled",
    params: LA303_PARAMS,
    applyDefaults: true,
    prerollSeconds: 0,
    encode: (name, value) => [la303Control(name, value)],
    realtime: (data) => la303Midi(data),
    channel: (message) => la303Midi(message),
    controller(cc, value) {
      const name = LA303_CC.get(cc);
      return name ? [name, value] : null;
    }
  }
};
var FREE_JP8000 = new URL("../firmware/jp8000-free.bin", import.meta.url);
async function bytesAt(url) {
  if (url.protocol === "file:") {
    const fs = globalThis.process?.getBuiltinModule?.("node:fs/promises");
    if (!fs) throw new Error(`${url.href}: file: URLs need Node >= 22.3 or Bun`);
    return new Uint8Array(await fs.readFile(url));
  }
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url.href}: HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}
function firmwareFor(model, given) {
  if (given !== void 0) return Promise.resolve(given);
  if (model === "virus-b") return Promise.reject(new RangeError("virus-b: pass the user's firmware (options.firmware)"));
  return model === "jp8000" ? bytesAt(FREE_JP8000) : Promise.resolve(void 0);
}
function define(name) {
  const model = MODELS[name];
  const byName = new Map(model.params.map((p) => [p.name, p]));
  const spec = { name, label: model.label, inputs: 0, outputs: 2, params: model.params, firmware: model.firmware };
  function valueOf(param, value) {
    const p = byName.get(param);
    if (!p) throw new RangeError(`${name}: unknown parameter "${param}"`);
    if (!Number.isFinite(value)) throw new RangeError(`${name}.${param}: value ${value} is not finite`);
    return Math.min(p.max, Math.max(p.min, Math.round(value)));
  }
  const messages3 = (param, value) => model.encode(param, valueOf(param, value));
  const initial = (params = {}) => {
    const given = Object.entries(params).map(([k, v]) => [k, valueOf(k, v)]);
    if (!model.applyDefaults) return given;
    const all = new Map(model.params.map((p) => [p.name, p.default]));
    for (const [k, v] of given) all.set(k, v);
    return [...all];
  };
  const panic = (channel) => (channel ? [channel - 1] : [...Array(16).keys()]).flatMap((c) => [Uint8Array.of(176 | c, 123, 0), Uint8Array.of(176 | c, 120, 0)]);
  function midiInput(options = {}) {
    const channel = options.channel ?? 1;
    if (!Number.isInteger(channel) || channel < 0 || channel > 16) throw new RangeError(`${name}: channel ${channel} is not 0-16`);
    if (options.overlap !== void 0 && options.overlap !== "retrigger" && options.overlap !== "slide")
      throw new RangeError(`${name}: overlap is 'retrigger' or 'slide'`);
    const overlap = name === "la303" ? createOverlap(() => options.overlap ?? "retrigger") : null;
    return (data) => {
      const status2 = data[0];
      if (status2 === void 0 || status2 < 128) return [];
      if (status2 === 240) {
        const last = data.length - 1;
        if (last < 1 || data[last] !== 247) return [];
        for (let i = 1; i < last; i++) if (data[i] >= 128) return [];
        return [Uint8Array.from(data)];
      }
      if (status2 >= 248) {
        const m = data.length === 1 ? model.realtime(data) : null;
        return m ? [m] : [];
      }
      if (status2 >= 240) return [];
      if (data.length !== ((status2 & 224) === 192 ? 2 : 3)) return [];
      for (let i = 1; i < data.length; i++) if (data[i] >= 128) return [];
      const message = Uint8Array.from(data);
      if (channel) message[0] = status2 & 240 | channel - 1;
      const taken = model.channel(message);
      if (!taken) return [];
      return overlap ? overlap(taken) : [taken];
    };
  }
  async function render(options) {
    const { sampleRate, frames } = options, tail = options.tail ?? 0;
    if (!Number.isSafeInteger(frames) || frames < 0) throw new RangeError(`${name}: frames must be a whole number of at least 0`);
    if (!(tail >= 0 && Number.isFinite(tail))) throw new RangeError(`${name}: tail must be at least 0 seconds`);
    const input = midiInput(options), channel = options.channel ?? 1;
    const entries = [];
    const at = (frame) => {
      if (!Number.isFinite(frame)) throw new RangeError(`${name}: event frame ${frame} is not a finite number`);
      return Math.max(0, Math.round(frame));
    };
    let order = 0;
    for (const [k, v] of initial(options.params)) for (const bytes of model.encode(k, v)) entries.push({ frame: 0, rank: 0, order: order++, bytes });
    for (const e of options.events ?? []) {
      const frame = at(e.frame);
      if (e.reset === void 0) {
        for (const bytes of messages3(e.param, e.value)) entries.push({ frame, rank: 1, order: order++, bytes });
      } else {
        if (e.reset !== true || e.param !== void 0 || e.value !== void 0)
          throw new RangeError(`${name}: a reset event is { frame, reset: true }, without param or value`);
        for (const bytes of panic(channel)) entries.push({ frame, rank: 1, order: order++, bytes });
      }
    }
    const midi = (options.midi ?? []).map((m, i) => ({ frame: at(m.frame), i, bytes: m.bytes })).sort((a, b) => a.frame - b.frame || a.i - b.i);
    for (const m of midi) for (const bytes of input(m.bytes)) entries.push({ frame: m.frame, rank: 2, order: order++, bytes });
    entries.sort((a, b) => a.frame - b.frame || a.rank - b.rank || a.order - b.order);
    const firmware = await firmwareFor(name, options.firmware);
    const synth = await OfflineVaSynth.open({
      model: name,
      sampleRate,
      prerollFrames: Math.round(model.prerollSeconds * sampleRate),
      ...firmware ? { firmware } : {},
      ...options.assetBase ? { assetBase: options.assetBase } : {}
    });
    try {
      const total = frames + Math.round(tail * sampleRate);
      const left = new Float32Array(total), right = new Float32Array(total);
      let next = 0;
      for (let from = 0; from < total; from += 128) {
        const n = Math.min(128, total - from), batch = [];
        while (next < entries.length && entries[next].frame < from + n) batch.push(entries[next++]);
        if (batch.length) synth.schedule(batch);
        synth.renderInto(left.subarray(from), right.subarray(from), n);
      }
      return [left, right];
    } finally {
      synth.close();
    }
  }
  async function live(context, options = {}) {
    const input = midiInput(options), start = initial(options.params);
    const firmware = await firmwareFor(name, options.firmware);
    const synth = await VaSynth.open({
      model: name,
      context,
      ...firmware ? { firmware } : {},
      ...options.assetBase ? { assetBase: options.assetBase } : {},
      ...options.latencyFrames === void 0 ? {} : { latencyFrames: options.latencyFrames },
      ...options.signal ? { signal: options.signal } : {},
      ...options.bootTimeoutMs === void 0 ? {} : { bootTimeoutMs: options.bootTimeoutMs },
      prerollFrames: Math.round(model.prerollSeconds * context.sampleRate)
    });
    const tracked = model.reader ? null : Object.fromEntries(model.params.map((p) => [p.name, p.default]));
    let failure, listener, reading = null;
    let queue = Promise.resolve();
    const failed = (error) => {
      failure ??= error instanceof Error ? error : new Error(String(error));
    };
    synth.onmidiout = (bytes) => {
      reading?.take(bytes);
      listener?.(bytes);
    };
    const contextTime = (ms) => {
      const stamp = context.getOutputTimestamp?.();
      if (stamp?.performanceTime && stamp.contextTime !== void 0) return stamp.contextTime + (ms - stamp.performanceTime) / 1e3;
      return context.currentTime + (ms - performance.now()) / 1e3;
    };
    const deliver = (out, time) => {
      if (!out.length) return;
      const when = time && time > 0 ? contextTime(time) : 0;
      if (when > context.currentTime) synth.scheduleTimed(out.map((bytes) => ({ time: when, bytes }))).catch(failed);
      else for (const bytes of out) synth.send(bytes).catch(failed);
    };
    const track = (bytes) => {
      if (!tracked || !model.controller || (bytes[0] & 240) !== 176) return;
      const hit = model.controller(bytes[1], bytes[2]);
      if (hit) tracked[hit[0]] = hit[1];
    };
    const begin = (reader) => new Promise((resolve, reject) => {
      reading = reader;
      const started = performance.now();
      const poll = () => {
        const result = reader.result();
        if (result) {
          reading = null;
          resolve(result);
          return;
        }
        if (synth.failure || performance.now() - started > 5e3) {
          reading = null;
          reject(synth.failure ?? new Error(`${name}: the instrument did not answer the parameter request`));
          return;
        }
        setTimeout(poll, 20);
      };
      Promise.all(reader.requests.map((bytes) => synth.send(bytes))).then(poll, (error) => {
        reading = null;
        reject(error);
      });
    });
    const read = () => {
      const next = queue.then(() => begin(model.reader()));
      queue = next.catch(() => void 0);
      return next;
    };
    if (model.primeRead) queue = begin(model.reader()).catch(() => void 0);
    try {
      await Promise.all(start.flatMap(([k, v]) => {
        if (tracked) tracked[k] = v;
        return model.encode(k, v).map((bytes) => synth.send(bytes));
      }));
    } catch (error) {
      await synth.close();
      throw error;
    }
    return {
      node: synth.output,
      synth,
      get onmidiout() {
        return listener;
      },
      set onmidiout(f) {
        listener = f;
      },
      get failure() {
        return failure ?? synth.failure;
      },
      receive(data, time) {
        const out = input(data);
        for (const bytes of out) track(bytes);
        deliver(out, time);
      },
      set(param, value, time) {
        const v = valueOf(param, value);
        if (tracked) tracked[param] = v;
        deliver(model.encode(param, v), time);
      },
      values: () => tracked ? Promise.resolve({ ...tracked }) : read(),
      close: () => synth.close()
    };
  }
  return { spec, messages: messages3, midiInput, render, live };
}
var jl8000 = define("jp8000");
var vaccineB = define("virus-b");
var ls101 = define("ls101");
var la303 = define("la303");
var INSTRUMENTS = { jp8000: jl8000, "virus-b": vaccineB, ls101, la303 };

// src/la303/presets.ts
var semitones = {
  C: 0,
  "C#": 1,
  D: 2,
  "D#": 3,
  E: 4,
  F: 5,
  "F#": 6,
  G: 7,
  "G#": 8,
  A: 9,
  "A#": 10,
  B: 11
};
function readStep(token) {
  if (token === "-") return { key: 0, time: "rest" };
  if (token === "~") return { key: 0, time: "tie" };
  const match = /^([A-G]#?)([1-4])(!?)(>?)$/.exec(token);
  if (!match) throw new Error("Bad factory pattern step: " + token);
  const semitone = semitones[match[1]];
  const octave = Number(match[2]);
  if (semitone === void 0 || octave === 4 && semitone !== 0)
    throw new Error("Pitch outside the LA-303 keyboard: " + token);
  const topC = semitone === 0 && octave >= 3;
  return {
    key: topC ? 12 : semitone,
    down: octave === 1,
    up: octave >= 3 && (!topC || octave === 4),
    accent: match[3] === "!",
    slide: match[4] === ">"
  };
}
function phrase(score, triplet = false, name = score) {
  const tokens = score.replaceAll("|", " ").trim().split(/\s+/);
  const steps = tokens.map((token) => Object.freeze(readStep(token)));
  if (!steps.length || steps.length > (triplet ? 15 : 16)) throw new Error("Factory pattern exceeds memory: " + name);
  let held = false;
  for (const step of steps) {
    if (step.time === "tie" && !held) throw new Error("A tie needs a note before it: " + name);
    held = step.time !== "rest";
  }
  return Object.freeze(steps);
}
function preset(genre, name, bpm, tone, score, triplet = false) {
  const steps = phrase(score, triplet, name);
  return Object.freeze({
    genre,
    name,
    bpm,
    triplet,
    steps,
    patch: Object.freeze({ tune: 64, volume: 102, waveform: 0, ...tone })
  });
}
var LA303_PRESETS = Object.freeze([
  // Trance: pedal tones under broken chords; slides bridge the top of each phrase.
  preset(
    "Trance",
    "Glass Meridian",
    138,
    { cutoff: 57, resonance: 85, envMod: 96, decay: 75, accent: 90 },
    "D2! D2 A2> C3 | D3! ~ A2 - | F2 D2! A2> C3 | G2! E2 C2> D2"
  ),
  preset(
    "Trance",
    "Blue Parallax",
    142,
    { cutoff: 72, resonance: 78, envMod: 71, decay: 83, accent: 77, waveform: 1 },
    "F#2! - C#3 F#2 | A2> B2 ~ C#3! | F#3! - E3 C#3 | A2 F#2! G#2> A2"
  ),
  preset(
    "Trance",
    "Orbit in E",
    136,
    { cutoff: 44, resonance: 62, envMod: 103, decay: 95, accent: 85 },
    "E2! B2 E3 - | G2 B2> D3! ~ | E2 E3! - B2 | G2> A2 B2 D2"
  ),
  preset(
    "Trance",
    "Violet Triplet",
    140,
    { cutoff: 66, resonance: 101, envMod: 88, decay: 58, accent: 92 },
    "A2! C3 E3> | G3! E3 C3 | A2! ~ D3 | E3 B2> A2",
    true
  ),
  preset(
    "Trance",
    "Low Tide",
    132,
    { cutoff: 39, resonance: 54, envMod: 80, decay: 112, accent: 61, waveform: 1 },
    "G1! ~ - G2 | F2> G2 ~ D2 | G1! D2 G2 - | A#2! ~ F2> G2"
  ),
  preset(
    "Trance",
    "Skyline Echo",
    145,
    { cutoff: 81, resonance: 92, envMod: 69, decay: 46, accent: 103 },
    "C2! G2 C3 D#3 | G3! - D#3> F3 | C2 G2! - C3 | A#2 G2 D#2> C2"
  ),
  // Techno: low repeating cells; the primary variations are the rests and accent displacement.
  preset(
    "Techno",
    "Switchyard",
    137,
    { cutoff: 52, resonance: 108, envMod: 99, decay: 43, accent: 108 },
    "C2! - C2 C2> | C#2 G1! - C2 | C2 - D#2! C2 | G1! - A#1> C2"
  ),
  preset(
    "Techno",
    "Basement Relay",
    130,
    { cutoff: 42, resonance: 69, envMod: 63, decay: 74, accent: 87, waveform: 1 },
    "F1! ~ - F2 | - F1! D#2> F2 | F1 - C2 - | F1! F1 G#1> A#1"
  ),
  preset(
    "Techno",
    "Ratchet Teeth",
    146,
    { cutoff: 82, resonance: 115, envMod: 82, decay: 26, accent: 104, volume: 96 },
    "D2! D2 - D2! | - F2 D2 D2 | D2! - A2> A#2 | D2! D2 C2 D2"
  ),
  // Fifteen sixteenths move this cell one sixteenth earlier on each lap against a four-beat kick.
  preset(
    "Techno",
    "Concrete Fold",
    134,
    { cutoff: 55, resonance: 93, envMod: 86, decay: 63, accent: 95 },
    "D#2! - D#2 G1 | D#2 - A1!> A#1 | D#2 D#2! - C#2 | D#2! A1 -"
  ),
  preset(
    "Techno",
    "Three Phase",
    141,
    { cutoff: 68, resonance: 87, envMod: 100, decay: 36, accent: 83, waveform: 1 },
    "B1! B1 - | D2!> F2 B1 | - B1 A1! | B1 F2> E2",
    true
  ),
  preset(
    "Techno",
    "Sub Channel",
    125,
    { cutoff: 34, resonance: 39, envMod: 71, decay: 89, accent: 72 },
    "A1! ~ - - | A1 - E2> G2 | A1! ~ C2 - | E2! - G1> A1"
  ),
  // Eurodance: space on the downbeat for the kick; octave answers and major/minor hook tones.
  preset(
    "Eurodance",
    "Night Shuttle",
    136,
    { cutoff: 69, resonance: 46, envMod: 83, decay: 58, accent: 78, waveform: 1 },
    "- - F2! F2 | - C3 F2! - | - - D#2! G#2 | - C3!> A#2 G2"
  ),
  preset(
    "Eurodance",
    "Neon Chorus",
    142,
    { cutoff: 80, resonance: 57, envMod: 92, decay: 70, accent: 88 },
    "E2! - B2 E3 | - G3! E3 B2 | D2! - A2 D3 | - F#3!> E3 B2"
  ),
  preset(
    "Eurodance",
    "Metro Bounce",
    132,
    { cutoff: 48, resonance: 41, envMod: 76, decay: 45, accent: 96, waveform: 1 },
    "- A1 A2! - | - A1 A2! C3 | - G1 G2! - | - E2> G2 A2!"
  ),
  preset(
    "Eurodance",
    "Silver Lining",
    128,
    { cutoff: 87, resonance: 52, envMod: 65, decay: 94, accent: 67 },
    "D2! ~ F#2 A2 | - D3! ~ A2 | G2! - B2 D3 | A2! ~ E2> F#2"
  ),
  preset(
    "Eurodance",
    "Pulse Parade",
    148,
    { cutoff: 63, resonance: 70, envMod: 84, decay: 38, accent: 94 },
    "G2! - G2 D3 | - A#2! G2 F2 | D#2! - G2 A#2 | F2 C3!> A#2 F2"
  ),
  preset(
    "Eurodance",
    "Lift Ticket",
    139,
    { cutoff: 75, resonance: 36, envMod: 100, decay: 67, accent: 63, waveform: 1 },
    "- B1 B2! | - F#2 D3 | - A1 A2! | C#3> B2 F#2",
    true
  ),
  // Industrial: flat seconds, tritones and pedal notes in heavier, asymmetrical phrases.
  preset(
    "Industrial",
    "Shear Press",
    118,
    { cutoff: 41, resonance: 101, envMod: 110, decay: 79, accent: 117, waveform: 1 },
    "F1! ~ - F1 | B1!> C2 F1 - | F#1! ~ F1 - | B2!> F2 F1 -"
  ),
  preset(
    "Industrial",
    "Cold Rivet",
    124,
    { cutoff: 85, resonance: 118, envMod: 73, decay: 31, accent: 114, volume: 96 },
    "C#2! - G2! C#2 | D2 - C#2 C#2! | - G1> G2 - | C#2! D2 C#2 -"
  ),
  preset(
    "Industrial",
    "Flywheel",
    110,
    { cutoff: 32, resonance: 60, envMod: 94, decay: 108, accent: 84 },
    "D1! ~ ~ - | F2!> E2 D1 - | D1! - G#1! ~ | D2 ~ C#2> D2"
  ),
  preset(
    "Industrial",
    "Break Contact",
    133,
    { cutoff: 59, resonance: 88, envMod: 50, decay: 47, accent: 111, waveform: 1 },
    "A1! - D#2 A1 | - A1! A#1> B1 | A1! - E2 A1 | - D#2! - -"
  ),
  preset(
    "Industrial",
    "Arc Furnace",
    122,
    { cutoff: 76, resonance: 107, envMod: 116, decay: 86, accent: 121, volume: 95 },
    "E2! ~ F2 | A#2!> B2 - | E1! E2 A#2 | F2!> E2 ~",
    true
  ),
  // Seven steps give the repeated hammer accent a different position in every bar.
  preset(
    "Industrial",
    "Rail Hammer",
    127,
    { cutoff: 45, resonance: 74, envMod: 101, decay: 39, accent: 119, waveform: 1 },
    "G1! - G1 C#2 | G1! A#1> A1"
  )
]);

// src/la303/pattern-library.ts
var LA303_PATTERN_SCORES = [
  // Trance / Goa: rolling sixteenths on the root with phrygian flat-second turns.
  { genre: "Trance", style: "Goa", name: "Saffron Spiral", bpm: 145, score: "E2! E2 E2 F2 | E2 E2 G2> A2 | E2! E2 E3 E2 | F2> E2 D2 E2" },
  { genre: "Trance", style: "Goa", name: "Temple Circuit", bpm: 146, score: "D2! D3 D2 D2 | D#2 D2 D3> C3 | D2! D2 A2 D2 | A#2> A2 F2 D#2" },
  { genre: "Trance", style: "Goa", name: "Lotus Engine", bpm: 144, score: "A1! A1 A2 A1 | A#1 A1 C2> D2 | A1! A2 A1 G2 | F2 E2 A#1> A1" },
  { genre: "Trance", style: "Goa", name: "Monsoon Logic", bpm: 147, score: "F#2! F#2 G2 F#2 | A2 F#2 F#3> E3 | F#2! G2 F#2 C#3 | D3> C#3 A2 G2" },
  { genre: "Trance", style: "Goa", name: "Mandala Drift", bpm: 142, score: "E2! E2 F2 | E2 G2> A2 | E2! E3 D3 | B2 F2> E2", triplet: true },
  { genre: "Trance", style: "Goa", name: "Ember Sutra", bpm: 148, score: "G1! G2 G1 G#1 | G1 G2 F2> D#2 | G1! G1 D2 G1 | G#1> G1 A#1 C2" },
  { genre: "Trance", style: "Goa", name: "Banyan Pulse", bpm: 143, score: "B1! B1 C2 B1 | B1 D2 B1 E2 | B1! C2> B1 F#2 | G2 F#2 E2> D2" },
  { genre: "Trance", style: "Goa", name: "Indigo Pilgrim", bpm: 145, score: "C#2! C#2 D2 C#2 | C#3 C#2 E2> F#2 | C#2! D2 C#2 B1" },
  { genre: "Trance", style: "Goa", name: "Neon Ashram", bpm: 146, score: "A2! A1 A1 A2 | A#2 A1 A1 C3 | A2! A1 A1 E2 | G2> F2 E2 A#1" },
  { genre: "Trance", style: "Goa", name: "Comet Chant", bpm: 142, score: "D2! D2 D#2 | D2 F2 D2 | A2! G2> F2 | D#2 D2 C3", triplet: true },
  // Trance / Psytrance: the off-beat gallop, a rest under the kick and three notes after it.
  { genre: "Trance", style: "Psytrance", name: "Fractal Gallop", bpm: 145, score: "- E1 E1 E1 | - E1 E1 F1 | - E1 E1 E1 | - E1 E2 E1" },
  { genre: "Trance", style: "Psytrance", name: "Spore Cascade", bpm: 146, score: "- F#1! F#1 F#1 | - F#1 F#1 G1 | - F#1! F#1 F#1 | - F#2 F#1 C#2" },
  { genre: "Trance", style: "Psytrance", name: "Hollow Mantis", bpm: 147, score: "- D1 D1 D2 | - D1 D1 D#1 | - D1 D2 D1 | - D1 A1> D1" },
  { genre: "Trance", style: "Psytrance", name: "Mycelium Rider", bpm: 145, score: "- G1 G1 G1 | - G1 G#1 G1 | - G1 G1 G2 | - G#1 G1 F1" },
  { genre: "Trance", style: "Psytrance", name: "Quartz Serpent", bpm: 148, score: "- A1 A1 A1 | - A1 A2 A1 | - A1 A1 A#1 | - A1 E2 A1" },
  { genre: "Trance", style: "Psytrance", name: "Nebula Hive", bpm: 142, score: "- C#1 C#1 C#1 | - C#1 D1 C#1 | - C#2 C#1 C#1" },
  { genre: "Trance", style: "Psytrance", name: "Plasma Glyph", bpm: 144, score: "- B1 B1 | - B1 C2 | - B1 B1 | - B2 B1", triplet: true },
  { genre: "Trance", style: "Psytrance", name: "Thorn Oracle", bpm: 146, score: "E1! E1 E1 E2 | F1 E1 E1 E2 | E1! E1 G1 E1 | E1 E2 F1 E1" },
  { genre: "Trance", style: "Psytrance", name: "Lucid Venom", bpm: 147, score: "- F1 F1 F1 | - F1 F2 F1 | - F#1 F1 F1 | - F1 C2> F1" },
  { genre: "Trance", style: "Psytrance", name: "Static Shaman", bpm: 143, score: "- D#1 D#1 D#1 | - E1 D#1 D#1 | - D#1 D#1 A1 | - D#1 E1 D#1" },
  // Trance / Classic Trance: pedal roots under broken minor chords.
  { genre: "Trance", style: "Classic Trance", name: "Glass Meridian", bpm: 138, score: "D2! D2 A2> C3 | D3! ~ A2 - | F2 D2! A2> C3 | G2! E2 C2> D2" },
  { genre: "Trance", style: "Classic Trance", name: "Violet Triplet", bpm: 140, score: "A2! C3 E3> | G3! E3 C3 | A2! ~ D3 | E3 B2> A2", triplet: true },
  { genre: "Trance", style: "Classic Trance", name: "Amber Horizon", bpm: 138, score: "A1! A2 A1 A2 | A1 A2 E2> A2 | F1! F2 F1 F2 | G1 G2 B1> C2" },
  { genre: "Trance", style: "Classic Trance", name: "Crystal Pilgrimage", bpm: 137, score: "D2! - D2 D3 | - D2 C3> D3 | A#1! - A#1 A#2 | - C2 C3> C2" },
  { genre: "Trance", style: "Classic Trance", name: "Starboard Lantern", bpm: 139, score: "E2! B2 E3 B2 | G2 B2 D3> E3" },
  { genre: "Trance", style: "Classic Trance", name: "Silken Aurora", bpm: 136, score: "G1! G2 D2 | G2 A#2> C3 | D#2! D#3 A#2 | F2 D2> G2", triplet: true },
  { genre: "Trance", style: "Classic Trance", name: "Paper Comets", bpm: 138, score: "B1! - B1 B2 | F#2 - B1 A2> | B2! - G1 G2 | D2 - F#1! F#2" },
  { genre: "Trance", style: "Classic Trance", name: "Lunar Ferry", bpm: 140, score: "C2! C2 G2 C3 | D#3 C3 G2 C2 | G#1! G#1 D#2 G#2 | A#1> C2 G2 D#2" },
  // Trance / Uplifting: off-beat bass, chord roots moving through the bar.
  { genre: "Trance", style: "Uplifting", name: "Blue Parallax", bpm: 142, score: "F#2! - C#3 F#2 | A2> B2 ~ C#3! | F#3! - E3 C#3 | A2 F#2! G#2> A2" },
  { genre: "Trance", style: "Uplifting", name: "Skyline Echo", bpm: 145, score: "C2! G2 C3 D#3 | G3! - D#3> F3 | C2 G2! - C3 | A#2 G2 D#2> C2" },
  { genre: "Trance", style: "Uplifting", name: "Zenith Ascent", bpm: 138, score: "- A1 - A2 | - A1 - A2 | - F1 - F2 | - G1 - G2" },
  { genre: "Trance", style: "Uplifting", name: "Seraph Wake", bpm: 139, score: "- D2 - D2! | - D2 - D3 | - E2 - E2! | - F#2 F#3> F#2" },
  { genre: "Trance", style: "Uplifting", name: "Gilded Tides", bpm: 140, score: "- G#1 G#1 G#2 | - A#1 A#1 A#2 | - C2 C2 C3 | - C2 G2> C3" },
  { genre: "Trance", style: "Uplifting", name: "Aurora Covenant", bpm: 137, score: "- C2 C3 | - D2 D3 | - E2 E3! | - B2> E3", triplet: true },
  { genre: "Trance", style: "Uplifting", name: "Heliotrope Rise", bpm: 138, score: "- D#2 - D#2 | - F2 - F2 | - G2 - G2! | - G2 A#2> G2" },
  { genre: "Trance", style: "Uplifting", name: "Ivory Summit", bpm: 136, score: "- A#1! A#1 A#2 | - C2! C2 C3 | - D2! D2 D3 | - F2 E2> D2" },
  // Trance / Progressive Trance: hypnotic off-beat rolls that change slowly.
  { genre: "Trance", style: "Progressive Trance", name: "Orbit in E", bpm: 136, score: "E2! B2 E3 - | G2 B2> D3! ~ | E2 E3! - B2 | G2> A2 B2 D2" },
  { genre: "Trance", style: "Progressive Trance", name: "Low Tide", bpm: 132, score: "G1! ~ - G2 | F2> G2 ~ D2 | G1! D2 G2 - | A#2! ~ F2> G2" },
  { genre: "Trance", style: "Progressive Trance", name: "Cobalt Drift", bpm: 132, score: "- D2 D2 D2 | - D2 D2 F2 | - D2 D2 D2 | - C2 D2 A1" },
  { genre: "Trance", style: "Progressive Trance", name: "Marble Current", bpm: 134, score: "- F#1 F#2 - | F#1 F#2 - A1 | F#2 - E2> F#2" },
  { genre: "Trance", style: "Progressive Trance", name: "Distant Harbor", bpm: 130, score: "A1! - A2 - | - A1 A2 C3 | A1! - A2 - | - G1 G2> A2" },
  { genre: "Trance", style: "Progressive Trance", name: "Slate Cathedral", bpm: 133, score: "- E2 E2 | - G2 E2 | - E2 E2 | - D2> E2", triplet: true },
  { genre: "Trance", style: "Progressive Trance", name: "Kelp Forest", bpm: 128, score: "- C2 - C2 | - C2 D#2 C2 | - C2 - G2 | - A#1 C2 G1" },
  // Trance / Acid Trance: squelching accents, slides and octave leaps over a driving root.
  { genre: "Trance", style: "Acid Trance", name: "Chrome Lotus", bpm: 140, score: "A1! A2 A1 C3> | A2 A1! E2 A1 | G2!> A2 A1 A1 | D#2 E2!> A2 A1" },
  { genre: "Trance", style: "Acid Trance", name: "Prism Venom", bpm: 142, score: "E2! E1 E2> G2 | E2 E3! E2 D3> | E3 B2 E2! E1 | F2> E2 G2! A2" },
  { genre: "Trance", style: "Acid Trance", name: "Ultraviolet Vein", bpm: 141, score: "D2! D2> D3 D2 | C3! D2 D2> F2 | D2! A2 D3> C3 | A#2 D2! D1 D2" },
  { genre: "Trance", style: "Acid Trance", name: "Mercury Ladder", bpm: 138, score: "C2! C#2> C2 G2 | C3! C2 C2 D#2> | F2 C2! C3> C2 | C#2! C2 G1 C2" },
  { genre: "Trance", style: "Acid Trance", name: "Solvent Sky", bpm: 143, score: "G1! G2> G1 | A#1 G2! D2> | D#2 G1 G2! | F2> G2 C2", triplet: true },
  { genre: "Trance", style: "Acid Trance", name: "Scorched Halo", bpm: 144, score: "F1! F2 F1 G#1> | F2! C2 F1 F2> | D#2 F1! C3> C2 | F1 F2" },
  { genre: "Trance", style: "Acid Trance", name: "Opal Corrosion", bpm: 139, score: "B1! - B2> B1 | D2! B1 - F#2> | B2 B1! - A2 | B1> C2! B1 B2" },
  { genre: "Trance", style: "Acid Trance", name: "Liquid Minaret", bpm: 140, score: "A#1! A#2 A#1 C#2> | D#2 A#1! A#2 F2 | A#1 F#2!> F2 A#1 | G#1 A#1! C#3> A#2" },
  { genre: "Trance", style: "Acid Trance", name: "Nitric Bloom", bpm: 142, score: "F#2! F#1 F#2 F#1> | A1! F#2 F#1 C#2 | F#1! F#2> E2 F#1 | B1> C#2 F#2! F#1" },
  { genre: "Trance", style: "Acid Trance", name: "Glimmer Serum", bpm: 145, score: "D2! D3> A2 | D2 F2! D2 | C3> D3 D2! | A1 D2> D#2", triplet: true },
  // Trance / Hard Trance: dense accented octaves at full tilt.
  { genre: "Trance", style: "Hard Trance", name: "Iron Paragon", bpm: 148, score: "E1! E2 E1 E2! | E1 E2 E1! E2 | G1! G2 G1 G2! | D1 D2 D1! D2" },
  { genre: "Trance", style: "Hard Trance", name: "Thunder Basilica", bpm: 150, score: "A1! A1 A2! A1 | A1 A2! A1 A1 | C2! C2 C3! C2 | B1 B1 B2! G2" },
  { genre: "Trance", style: "Hard Trance", name: "Steel Seraph", bpm: 147, score: "D2! D2 D3 D2! | F2 D2 D3! D2 | A#1! A#1 A#2 A#1! | C2 C2 C3! A2" },
  { genre: "Trance", style: "Hard Trance", name: "Forge Anthem", bpm: 149, score: "F1! F2 F1 | F2! F1 F2 | C#2! C#3 C#2 | D#2! D#3 C2", triplet: true },
  { genre: "Trance", style: "Hard Trance", name: "Granite Choir", bpm: 146, score: "- G1! G2 G1 | - G1! G2 G1 | - D#1! D#2 D#1 | - F1! F2 F1" },
  { genre: "Trance", style: "Hard Trance", name: "Vortex Sentinel", bpm: 150, score: "B1! B2 B1 B2! | B1 B2 D2! B1 | F#2! B1 B2 A2" },
  { genre: "Trance", style: "Hard Trance", name: "Overdrive Psalm", bpm: 147, score: "C2! C3 C2! C3 | D#2 C2! G2 C2 | C2! C3 C2! C3 | A#1 C2! G1> C2" },
  // Trance / Tech Trance: clipped percussive notes and displaced accents.
  { genre: "Trance", style: "Tech Trance", name: "Circuit Cantor", bpm: 138, score: "A1! - A1 A2 | - A1! - E2 | A1 - A1! G2 | - A1 C2> A1" },
  { genre: "Trance", style: "Tech Trance", name: "Titanium Veil", bpm: 140, score: "E1! E1 - E2! | - E1 E1 - | E1! - G1 E2! | - E1 D2 -" },
  { genre: "Trance", style: "Tech Trance", name: "Pylon Static", bpm: 136, score: "D2! - D2 | D3! D2 - | D2! - F2 | C3! D2 -", triplet: true },
  { genre: "Trance", style: "Tech Trance", name: "Neural Tundra", bpm: 139, score: "F#1! F#1 F#2 - | F#1! - F#1 A1 | F#1! F#1 F#2 - | E2! - C#2> F#1" },
  { genre: "Trance", style: "Tech Trance", name: "Signal Monolith", bpm: 141, score: "C#2! - C#2 C#3 | - C#2! D2 - | C#2 C#3! - G#1" },
  { genre: "Trance", style: "Tech Trance", name: "Laser Liturgy", bpm: 137, score: "G1! - G2! G1 | - G1 A#1 - | G1! - G2! G1 | - F1> G1 D2" },
  // Techno / Acid Techno: chromatic squelch, slides and accents on a low root.
  { genre: "Techno", style: "Acid Techno", name: "Switchyard", bpm: 137, score: "C2! - C2 C2> | C#2 G1! - C2 | C2 - D#2! C2 | G1! - A#1> C2" },
  { genre: "Techno", style: "Acid Techno", name: "Rust Squall", bpm: 138, score: "C2! C2 C3> C2 | D#2! C2> C#2 C2 | C2! G1 C2 C3! | A#1> C2 D#2! C2" },
  { genre: "Techno", style: "Acid Techno", name: "Smelter Riot", bpm: 140, score: "D1! D2> D1 D1 | D2! D#2 D1 F2> | D2 D1! D2 A1 | D1 C2!> D2 D1" },
  { genre: "Techno", style: "Acid Techno", name: "Copper Tongue", bpm: 136, score: "F1! F1 F2! F1> | G#1 F1 F2> F#2 | F1! F2 C2 F1 | F#1!> F1 D#2 F2" },
  { genre: "Techno", style: "Acid Techno", name: "Warehouse Hydra", bpm: 139, score: "E1! E2> E1 G1 | E2! E1 A#1> E1 | E1! E2 D2> E2 | E1 G1!" },
  { genre: "Techno", style: "Acid Techno", name: "Toxic Carousel", bpm: 142, score: "A1! A2> A1 | C2! A1 A#1> | A1 A2! G2 | E2> A1 A2", triplet: true },
  { genre: "Techno", style: "Acid Techno", name: "Squelch Syndicate", bpm: 137, score: "G1! - G1 G2> | G1! A#1 - G1 | G2!> G1 - C#2 | G1! G1 D2> G1" },
  { genre: "Techno", style: "Acid Techno", name: "Lysergic Switch", bpm: 140, score: "B1! B1 B2 B1> | C2! B1 B2> D2 | B1! B2 B1> A1 | B1 F2! B1 B2" },
  { genre: "Techno", style: "Acid Techno", name: "Bunker Chemistry", bpm: 135, score: "A#1! A#1> B1 A#1 | A#2! A#1 A#1 F2> | A#1 A#2! A#1> C#2 | A#1! E2 A#1 A#2" },
  { genre: "Techno", style: "Acid Techno", name: "Pressure Drip", bpm: 144, score: "C#2! C#2> D2 C#2 | C#3! C#2 G#1> C#2 | E2! C#2" },
  { genre: "Techno", style: "Acid Techno", name: "Molten Sermon", bpm: 141, score: "D#1! D#2 D#1> E1 | D#1 D#2! F#1 D#1 | A1!> D#2 D#1 D#1 | D#2! C#2> D#2 D#1" },
  { genre: "Techno", style: "Acid Techno", name: "Feral Oscillation", bpm: 143, score: "E2! E1> E2 | G2! E2 F2> | E2 E1! B1 | D2> E2 E1!", triplet: true },
  // Techno / Detroit: soulful dorian and minor-seventh lines with room to breathe.
  { genre: "Techno", style: "Detroit", name: "Basement Relay", bpm: 130, score: "F1! ~ - F2 | - F1! D#2> F2 | F1 - C2 - | F1! F1 G#1> A#1" },
  { genre: "Techno", style: "Detroit", name: "Assembly Dawn", bpm: 128, score: "A1! - A2 - | C2 - E2 G2 | A1! - A2 - | F#2> G2 E2 C2" },
  { genre: "Techno", style: "Detroit", name: "Motor Requiem", bpm: 130, score: "F1! - F2 G#2 | - C2 D#2 - | F1! - F2 A#2 | - C3 D2> D#2" },
  { genre: "Techno", style: "Detroit", name: "Chrome Pastoral", bpm: 127, score: "D2! ~ A2 C3 | - D2 F2 E2 | D2! ~ A2 B2 | - G2> A2 F2" },
  { genre: "Techno", style: "Detroit", name: "Cobalt Factory", bpm: 131, score: "E2! - B2 | D3 - E2 | G2! - D3 | B2> A2 G2", triplet: true },
  { genre: "Techno", style: "Detroit", name: "Velvet Machinery", bpm: 129, score: "G1! G2 - A#2 | - D2 F2 - | G1! G2 - E2 | - F2> G2 D2" },
  { genre: "Techno", style: "Detroit", name: "Satellite Orchard", bpm: 133, score: "C2! - C2 D#2 | G2 - A#2 - | C2! - C2 F2 | G#2 - G2> F2" },
  { genre: "Techno", style: "Detroit", name: "Glasshouse Soul", bpm: 126, score: "B1! - F#2 A2 | - B1 D2 - | E2! - C#2> D2" },
  // Techno / Minimal: sparse cells, long rests and ties.
  { genre: "Techno", style: "Minimal", name: "Pinhole Grid", bpm: 126, score: "A1! ~ - - | - - A1 - | - - - E2 | - A1 - -" },
  { genre: "Techno", style: "Minimal", name: "Bare Lattice", bpm: 125, score: "D2! - - - | D2 - - - | - - F2 - | - D2 ~ -" },
  { genre: "Techno", style: "Minimal", name: "Quiet Mechanism", bpm: 128, score: "G1! - - G1 | - - - - | G1 - - A#1 | - - G1 -" },
  { genre: "Techno", style: "Minimal", name: "Thin Ledger", bpm: 127, score: "C2! - - C2 | - - D#2 - | - C2 - -" },
  { genre: "Techno", style: "Minimal", name: "Single Filament", bpm: 124, score: "E1! - - | - E1 - | - - B1 | - E1 ~", triplet: true },
  { genre: "Techno", style: "Minimal", name: "Grey Abacus", bpm: 129, score: "F1! ~ ~ - | - F1 - - | - - G#1 - | F1 - - -" },
  { genre: "Techno", style: "Minimal", name: "Muted Coordinates", bpm: 126, score: "B1! - B1 - | - - - - | - B2 - - | B1 - - -" },
  { genre: "Techno", style: "Minimal", name: "Hairline Echo", bpm: 130, score: "D#2! - - D#2 | - - - G1 | - -" },
  // Techno / Hard Techno: relentless accented roots and stabbing semitones.
  { genre: "Techno", style: "Hard Techno", name: "Ratchet Teeth", bpm: 146, score: "D2! D2 - D2! | - F2 D2 D2 | D2! - A2> A#2 | D2! D2 C2 D2" },
  { genre: "Techno", style: "Hard Techno", name: "Anvil Doctrine", bpm: 148, score: "C2! C2 C2! C2 | C#2! C2 C2 C2! | C2 C2! G1 C2 | C2! C2 C#2! C2" },
  { genre: "Techno", style: "Hard Techno", name: "Pneumatic Choir", bpm: 145, score: "F1! F1 - F1! | F1 - F1! F1 | F#1! F1 - F1! | F1 F2! F1 -" },
  { genre: "Techno", style: "Hard Techno", name: "Riot Turbine", bpm: 150, score: "A1! A1 A1 A2! | A1 A1 A#1! A1 | A1! A1 A1 A2! | E2! A1 A1 A1" },
  { genre: "Techno", style: "Hard Techno", name: "Kevlar Stomp", bpm: 147, score: "D1! D1 D2! | D1 D1 D#1! | D1! D1 D2! | A1! D1 D1", triplet: true },
  { genre: "Techno", style: "Hard Techno", name: "Brutalist Engine", bpm: 146, score: "E1! E1 E2! E1 | - E1! E1 F1! | E1 E2! E1 - | E1! A#1! E1 E1" },
  { genre: "Techno", style: "Hard Techno", name: "Hammerlock Pulse", bpm: 149, score: "G1! G1 G2! G1 | G1! G#1 G1 G2! | G1 G1! D2 G1 | G1! G1" },
  { genre: "Techno", style: "Hard Techno", name: "Overload District", bpm: 144, score: "B1! - B1! B1 | B1! - C2! B1 | B1! - B1! B2 | B1! - F2! B1" },
  // Techno / Industrial: flat seconds, tritones and pedal notes in heavy, uneven phrases.
  { genre: "Techno", style: "Industrial", name: "Shear Press", bpm: 118, score: "F1! ~ - F1 | B1!> C2 F1 - | F#1! ~ F1 - | B2!> F2 F1 -" },
  { genre: "Techno", style: "Industrial", name: "Cold Rivet", bpm: 124, score: "C#2! - G2! C#2 | D2 - C#2 C#2! | - G1> G2 - | C#2! D2 C#2 -" },
  { genre: "Techno", style: "Industrial", name: "Flywheel", bpm: 110, score: "D1! ~ ~ - | F2!> E2 D1 - | D1! - G#1! ~ | D2 ~ C#2> D2" },
  { genre: "Techno", style: "Industrial", name: "Break Contact", bpm: 133, score: "A1! - D#2 A1 | - A1! A#1> B1 | A1! - E2 A1 | - D#2! - -" },
  { genre: "Techno", style: "Industrial", name: "Arc Furnace", bpm: 122, score: "E2! ~ F2 | A#2!> B2 - | E1! E2 A#2 | F2!> E2 ~", triplet: true },
  { genre: "Techno", style: "Industrial", name: "Rail Hammer", bpm: 127, score: "G1! - G1 C#2 | G1! A#1> A1" },
  { genre: "Techno", style: "Industrial", name: "Smokestack Liturgy", bpm: 120, score: "D1! ~ D#1 - | D1 G#1!> A1 D1 | - D1! ~ D#2 | G#1! - D1 -" },
  // Techno / Dub Techno: held roots that leave space for chord echoes.
  { genre: "Techno", style: "Dub Techno", name: "Sub Channel", bpm: 125, score: "A1! ~ - - | A1 - E2> G2 | A1! ~ C2 - | E2! - G1> A1" },
  { genre: "Techno", style: "Dub Techno", name: "Fog Relay", bpm: 120, score: "C2! ~ ~ - | - - - - | D#2 ~ - - | - - G1 -" },
  { genre: "Techno", style: "Dub Techno", name: "Harbour Static", bpm: 118, score: "A1! ~ ~ ~ | - - E2 ~ | - - - - | G1 ~ - -" },
  { genre: "Techno", style: "Dub Techno", name: "Murmur Basin", bpm: 122, score: "F1! ~ ~ | - - C2 | ~ - - | D#2 ~ -", triplet: true },
  { genre: "Techno", style: "Dub Techno", name: "Moss Transmission", bpm: 124, score: "D2! ~ - - | - D2 ~ - | - - A1 ~ | - - - -" },
  { genre: "Techno", style: "Dub Techno", name: "Lowlight Reverie", bpm: 116, score: "G1! ~ ~ - | - A#1 ~ - | - - D2 -" },
  // Techno / Hypnotic: one cell repeated with small displacements.
  { genre: "Techno", style: "Hypnotic", name: "Concrete Fold", bpm: 134, score: "D#2! - D#2 G1 | D#2 - A1!> A#1 | D#2 D#2! - C#2 | D#2! A1 -" },
  { genre: "Techno", style: "Hypnotic", name: "Three Phase", bpm: 141, score: "B1! B1 - | D2!> F2 B1 | - B1 A1! | B1 F2> E2", triplet: true },
  { genre: "Techno", style: "Hypnotic", name: "Looping Monastery", bpm: 132, score: "E1! E2 E1 E1 | E2 E1 E1 E2 | E1! E2 E1 E1 | E2 E1 G1 E2" },
  { genre: "Techno", style: "Hypnotic", name: "Pendulum Ward", bpm: 130, score: "- A1 A1 - | A1 - A1 A2 | - A1 A1 - | A1 - C2 A2" },
  { genre: "Techno", style: "Hypnotic", name: "Iris Rotation", bpm: 134, score: "D2! D2 - D2 | F2 D2 - D2 | D2! - D2 C2 | D2" },
  { genre: "Techno", style: "Hypnotic", name: "Wheel of Smoke", bpm: 131, score: "G1! G1 G2 | G1 G1 A#1 | G1! G1 G2 | G1 F1 G1", triplet: true },
  { genre: "Techno", style: "Hypnotic", name: "Mirror Corridor", bpm: 129, score: "C#2! C#2 C#2 - | C#2 C#2 E2 - | C#2! C#2 C#2 - | C#2 B1 C#2 -" },
  // House / Acid House: the original squelch, octave jumps, slides and accents.
  { genre: "House", style: "Acid House", name: "Jacking Silhouette", bpm: 124, score: "A1! A2> A1 A1 | C2! A1 A2 - | A1 A1! E2> A1 | G1 A1! A2 C3" },
  { genre: "House", style: "Acid House", name: "Wobble Parlour", bpm: 122, score: "C2! - C3> C2 | D#2! C2 - G1 | C2 C2! A#1> C2 | - C3! G2 D#2" },
  { genre: "House", style: "Acid House", name: "Basement Bloom", bpm: 125, score: "E1! E2 - E1 | G1> A1 E1! - | E2 E1 D2! E1 | B1> C2 E1 E2!" },
  { genre: "House", style: "Acid House", name: "Strobe Lemonade", bpm: 123, score: "G1! G1> G2 G1 | - A#1! G1 G2 | D2> D#2 G1! - | F1 G1 G2! G1" },
  { genre: "House", style: "Acid House", name: "Rubber Dial", bpm: 121, score: "D2! D2 D3> D2 | - F2! D2 C3> | C2 D2! - D2 | A1> D2 D2! F2" },
  { genre: "House", style: "Acid House", name: "Vinyl Mirage", bpm: 126, score: "F1! F2> F1 G#1 | F1! - C2> F2 | F1 D#2! F1 - | F2! F1" },
  { genre: "House", style: "Acid House", name: "Neon Gutter", bpm: 124, score: "A#1! A#2> A#1 | C#2! A#1 - | A#1 F2> A#2 | G#1! A#1 C#2", triplet: true },
  { genre: "House", style: "Acid House", name: "Squelch Mosaic", bpm: 127, score: "B1! B1 B2> D3 | B1! - B1 A2> | B2 B1! - E2 | F#2> B1 B1! B2" },
  { genre: "House", style: "Acid House", name: "Sweatbox Signal", bpm: 120, score: "D#2! D#1> D#2 - | F#2! D#2 D#1 C#2> | D#2 - D#1! A#1" },
  { genre: "House", style: "Acid House", name: "Lamplight Squelch", bpm: 125, score: "G#1! - G#2 G#1 | B1!> C#2 G#1 - | G#1 G#2! D#2> G#1 | - F#2! G#1 G#2" },
  { genre: "House", style: "Acid House", name: "Phosphor Groove", bpm: 122, score: "E2! E1 E2> | G2! E2 D2 | E1! E2> B1 | D2 E2! E1", triplet: true },
  { genre: "House", style: "Acid House", name: "Apricot Static", bpm: 126, score: "C#2! C#2> C#3 C#2 | E2! C#2 - C#2 | G#1> C#2 C#3! B2 | C#2 - F#2!> E2" },
  // House / Chicago: raw jacking riffs, simple and punchy.
  { genre: "House", style: "Chicago", name: "Lakeshore Jack", bpm: 122, score: "C2! - C2 - | D#2 - C2 - | G1! - G1 - | A#1 - C2 -" },
  { genre: "House", style: "Chicago", name: "Brick Lantern", bpm: 120, score: "- A1 A1 - | A2 - A1 - | - G1 G1 - | G2 - E2 -" },
  { genre: "House", style: "Chicago", name: "Velour Jacker", bpm: 124, score: "F1! F1 - F2 | - F1 G#1 - | F1! F1 - F2 | - D#2 C2 -" },
  { genre: "House", style: "Chicago", name: "Turntable Gospel", bpm: 121, score: "E1! - E2 | G1 - E2 | E1! - B1 | D2 - E2", triplet: true },
  { genre: "House", style: "Chicago", name: "Rooftop Preacher", bpm: 123, score: "D2! - D2 D3 | - D2 - C3 | D2! - D2 A2 | - F2 G2 -" },
  { genre: "House", style: "Chicago", name: "Copper Elevator", bpm: 125, score: "G1! G1 - G2 | - G1 - A#1 | C2! - G1 - | F1 - G2 G1" },
  { genre: "House", style: "Chicago", name: "Sidewalk Pulse", bpm: 119, score: "B1! - B1 D2 | - B1 - F#2 | - E2 D2 -" },
  { genre: "House", style: "Chicago", name: "Midway Strut", bpm: 126, score: "A#1! - A#2 - | A#1 - A#2 A#1 | - G#1 - G#2 | F1 - G#1> A#1" },
  // House / Deep House: warm held roots and minor-seventh colour.
  { genre: "House", style: "Deep House", name: "Suede Undertow", bpm: 120, score: "A1! ~ - C2 | - E2 ~ - | G1! ~ - A1 | - C2 B1> A1" },
  { genre: "House", style: "Deep House", name: "Cedar Lounge", bpm: 122, score: "D2! ~ - F2 | - A2 - D2 | C2! ~ - E2 | - G2 F2 -" },
  { genre: "House", style: "Deep House", name: "Twilight Terrace", bpm: 118, score: "F1! ~ C2 | - D#2 F2 | C#2! ~ G#1 | - C2 D#2", triplet: true },
  { genre: "House", style: "Deep House", name: "Rosewood Hush", bpm: 121, score: "E2! ~ ~ G2 | - B1 ~ - | C2! ~ ~ E2 | - D2 ~ -" },
  { genre: "House", style: "Deep House", name: "Linen Pulse", bpm: 123, score: "G1! ~ - A#1 | - D2 ~ F2 | - D#2 D2 -" },
  { genre: "House", style: "Deep House", name: "Candlewick Groove", bpm: 124, score: "B1! - B1 D2 | ~ - F#2 - | A1! - A1 C#2 | ~ - E2 -" },
  { genre: "House", style: "Deep House", name: "Moonlit Atrium", bpm: 119, score: "C#2! ~ - E2 | G#2 ~ - - | A1! ~ - C#2 | E2 ~ B1> C#2" },
  // House / Tech House: tight, groovy and percussive.
  { genre: "House", style: "Tech House", name: "Shuffle Protocol", bpm: 126, score: "A1! - - A1 | - A1 C2 - | A1! - - A2 | - G1 - A1" },
  { genre: "House", style: "Tech House", name: "Elastic Compass", bpm: 125, score: "- D1 D2 - | D1! - - D2 | - D1 D2 - | F1! - C2 -" },
  { genre: "House", style: "Tech House", name: "Pocket Swing", bpm: 127, score: "G1! - G2 | - G1 A#1 | G1! - G2 | F1 - G1", triplet: true },
  { genre: "House", style: "Tech House", name: "Snapback Ritual", bpm: 124, score: "E1! E1 - E2 | - - E1 G1 | E1! E1 - B1 | - D2 - E1" },
  { genre: "House", style: "Tech House", name: "Nickel Swagger", bpm: 128, score: "C2! - C2 - | C2 - D#2 C2 | - C2 - G1 | A#1 - C2 -" },
  { genre: "House", style: "Tech House", name: "Loft Mechanics", bpm: 126, score: "F1! - F2 - | F1 F1 - G#1 | - F1 C2 -" },
  { genre: "House", style: "Tech House", name: "Sundown Shuffle", bpm: 125, score: "B1! - B1 B2 | - B1 - - | B1! - D2 E2 | - B1 F#1 -" },
  // House / Progressive House: rolling off-beats under slow chord changes.
  { genre: "House", style: "Progressive House", name: "Coastal Cartography", bpm: 124, score: "- A1 A1 A2 | - A1 A1 A2 | - F1 F1 F2 | - G1 G1 G2" },
  { genre: "House", style: "Progressive House", name: "Lantern Valley", bpm: 126, score: "D2! - D2 - | F2 - D2 A2 | C2! - C2 - | A#1 - C2 E2" },
  { genre: "House", style: "Progressive House", name: "Glacier Pathway", bpm: 122, score: "- E2 E2 | - E2 G2 | - C2 C2 | - D2 B1", triplet: true },
  { genre: "House", style: "Progressive House", name: "Driftwood Signal", bpm: 127, score: "- G1 G2 G1 | - G1 G2 A#1 | - D#1 D#2 D#1 | - F1 F2 D2" },
  { genre: "House", style: "Progressive House", name: "Horizon Weave", bpm: 125, score: "B1! - - B1 | - B1 D2 - | G1! - - G1 | - A1 C#2 -" },
  { genre: "House", style: "Progressive House", name: "Cirrus Avenue", bpm: 128, score: "- C#2 C#2 C#3 | - C#2 E2 - | - B1 B1 B2" },
  // House / Hard House: pumping off-beat octaves with hard accents.
  { genre: "House", style: "Hard House", name: "Rave Turnstile", bpm: 145, score: "- A1 A2! A1 | - A1 A2! A1 | - A1 A2! A1 | - C2 C3! A2" },
  { genre: "House", style: "Hard House", name: "Strobe Parliament", bpm: 148, score: "- D2! D3 - | - D2! D3 - | - F2! F3 - | - C2! C3 -" },
  { genre: "House", style: "Hard House", name: "Turbo Pavilion", bpm: 142, score: "E1! E2 - E2 | E1! E2 - E2 | G1! G2 - G2 | D1! D2 - D2" },
  { genre: "House", style: "Hard House", name: "Neon Stampede", bpm: 150, score: "G1! G2 G2 | - G2! G1 | A#1! A#2 A#2 | - F2! G2", triplet: true },
  { genre: "House", style: "Hard House", name: "Gatecrash Carnival", bpm: 146, score: "- F#1 F#2! - | F#1 F#2! - F#2 | - F#1 F#2! - | E1 E2! - C#2" },
  { genre: "House", style: "Hard House", name: "Laser Barricade", bpm: 144, score: "- B1 B2! B1 | - B1 B2! D2 | - A1 A2! A1" },
  // House / Filter House: disco octaves made for a sweeping cutoff.
  { genre: "House", style: "Filter House", name: "Glitterball Sweep", bpm: 124, score: "A1! A2 - A1 | A2 - A1 A2 | D2! D3 - D2 | E2 - E3 E2" },
  { genre: "House", style: "Filter House", name: "Satin Cutoff", bpm: 122, score: "F1! - F2 F1 | - F2 F1 - | A#1! - A#2 A#1 | - C2 C3 -" },
  { genre: "House", style: "Filter House", name: "Sequin Riviera", bpm: 125, score: "C2! C3 - | C2 C3 - | G1! G2 - | A1 A2 -", triplet: true },
  { genre: "House", style: "Filter House", name: "Parquet Shimmer", bpm: 123, score: "D2! D3 D2 - | D2 D3 - D2 | B1! B2 B1 - | G1 G2 A1 A2" },
  { genre: "House", style: "Filter House", name: "Champagne Veranda", bpm: 126, score: "G1! - G2 - | G1 G2 - F2 | E1! - E2 - | C2 C3 - D2" },
  { genre: "House", style: "Filter House", name: "Mirrorball Lagoon", bpm: 121, score: "E1! E2 - E1 | E2 - G#1 G#2 | A1! A2 - B1 | B2 -" },
  // Eurodance / Classic Eurodance: free downbeat for the kick, octave bounce after it.
  { genre: "Eurodance", style: "Classic Eurodance", name: "Night Shuttle", bpm: 136, score: "- - F2! F2 | - C3 F2! - | - - D#2! G#2 | - C3!> A#2 G2" },
  { genre: "Eurodance", style: "Classic Eurodance", name: "Metro Bounce", bpm: 132, score: "- A1 A2! - | - A1 A2! C3 | - G1 G2! - | - E2> G2 A2!" },
  { genre: "Eurodance", style: "Classic Eurodance", name: "Starlit Arcade", bpm: 136, score: "- A1 A2 - | - A1 A2 A1 | - F1 F2 - | - G1 G2 G1" },
  { genre: "Eurodance", style: "Classic Eurodance", name: "Sapphire Boulevard", bpm: 138, score: "- D2 D3 D2 | - D2 D3 - | - A#1 A#2 A#1 | - C2 C3 -" },
  { genre: "Eurodance", style: "Classic Eurodance", name: "Ferris Heartbeat", bpm: 134, score: "- E1 E2 | - E1 E2 | - C1 C2 | - D1 D2", triplet: true },
  { genre: "Eurodance", style: "Classic Eurodance", name: "Prism Romance", bpm: 140, score: "- G1 G2! G1 | - G1 G2! A#1 | - D#1 D#2! D#1 | - F1 F2! D2" },
  { genre: "Eurodance", style: "Classic Eurodance", name: "Electric Postcard", bpm: 132, score: "- B1 B2 B1 | - B1 B2 - | - G1 G2 G1 | - A1 A2 F#2" },
  { genre: "Eurodance", style: "Classic Eurodance", name: "Gemini Pulse", bpm: 142, score: "- C2 C3 C2 | - C2 C3 - | - G#1 G#2 A#2" },
  // Eurodance / Hands Up: bright off-beat drive under a chorus hook.
  { genre: "Eurodance", style: "Hands Up", name: "Neon Chorus", bpm: 142, score: "E2! - B2 E3 | - G3! E3 B2 | D2! - A2 D3 | - F#3!> E3 B2" },
  { genre: "Eurodance", style: "Hands Up", name: "Pulse Parade", bpm: 148, score: "G2! - G2 D3 | - A#2! G2 F2 | D#2! - G2 A#2 | F2 C3!> A#2 F2" },
  { genre: "Eurodance", style: "Hands Up", name: "Confetti Rocket", bpm: 145, score: "- G1 G2 G1 | - G1 G2 B1 | - E1 E2 E1 | - D1 D2 F#1" },
  { genre: "Eurodance", style: "Hands Up", name: "Skyward Fanfare", bpm: 148, score: "- A2! - A2 | - A2! - C3 | - F2! - F2 | - G2! - E2" },
  { genre: "Eurodance", style: "Hands Up", name: "Laserlight Promise", bpm: 144, score: "- F2 F3 | - F2 C3 | - C#2 C#3 | - D#2 D#3", triplet: true },
  { genre: "Eurodance", style: "Hands Up", name: "Glowstick Harbor", bpm: 146, score: "- D2 D3! D2 | - D2 D3! A2 | - B1 B2! B1 | - A1 A2! C#2" },
  { genre: "Eurodance", style: "Hands Up", name: "Rainbow Velocity", bpm: 150, score: "- E2 E2 E3! | - E2 E2 E3! | - C2 C2 C3! | - D2 D2 B2!" },
  // Eurodance / Italo Disco: steady octave pulses that walk the chord roots.
  { genre: "Eurodance", style: "Italo Disco", name: "Silver Lining", bpm: 128, score: "D2! ~ F#2 A2 | - D3! ~ A2 | G2! - B2 D3 | A2! ~ E2> F#2" },
  { genre: "Eurodance", style: "Italo Disco", name: "Moonbeam Cabriolet", bpm: 120, score: "A1 A2 A1 A2 | A1 A2 A1 A2 | F1 F2 F1 F2 | G1 G2 G1 G2!" },
  { genre: "Eurodance", style: "Italo Disco", name: "Neon Gondola", bpm: 118, score: "D2! D3 D2 D3 | D2 D3 D2 D3 | A#1! A#2 A#1 A#2 | C2 C3 C2 C3" },
  { genre: "Eurodance", style: "Italo Disco", name: "Cassette Sunset", bpm: 124, score: "E2! - E3 E2 | - E3 E2 E3 | C2! - C3 C2 | - D3 D2 B1" },
  { genre: "Eurodance", style: "Italo Disco", name: "Lido Snapshot", bpm: 122, score: "G1! G2 G1 | G2 G1 G2 | D#1! D#2 D#1 | F1 F2 D2", triplet: true },
  { genre: "Eurodance", style: "Italo Disco", name: "Satin Spaceship", bpm: 126, score: "F#1! F#2 F#1 F#2 | E1 E2 C#2> D2" },
  // Eurodance / Eurotrance: trance rolls with pop chord movement.
  { genre: "Eurodance", style: "Eurotrance", name: "Lift Ticket", bpm: 139, score: "- B1 B2! | - F#2 D3 | - A1 A2! | C#3> B2 F#2", triplet: true },
  { genre: "Eurodance", style: "Eurotrance", name: "Polar Beacon", bpm: 138, score: "- A1 A2 A2 | - A1 A2 C3 | - F1 F2 F2 | - G1 G2 E2" },
  { genre: "Eurodance", style: "Eurotrance", name: "Velocity Garden", bpm: 140, score: "- E2 - E3 | - E2 - B2 | - C2 - C3 | - D2 F#2> G2" },
  { genre: "Eurodance", style: "Eurotrance", name: "Hologram Sunrise", bpm: 137, score: "- D2 D2 - | D3! - D2 D2 | - A#1 A#1 - | C3! - C2 C2" },
  { genre: "Eurodance", style: "Eurotrance", name: "Ozone Dancer", bpm: 141, score: "- G2 G3 | - G2 D3 | - D#2 D#3 | - F2 A#2", triplet: true },
  { genre: "Eurodance", style: "Eurotrance", name: "Satellite Lullaby", bpm: 139, score: "- B1 B2 B1 | B2! - B1 B2 | - G1 G2 G1 | A2! - A1 F#2" },
  // Electro: syncopated, staccato machine funk.
  { genre: "Electro", style: "Electro", name: "Android Cipher", bpm: 128, score: "C2! - - C2 | - D#2 - - | C2! - G1 - | - A#1 C2 -" },
  { genre: "Electro", style: "Electro", name: "Vector Strut", bpm: 130, score: "E1! - E2 - | - E1 - G1 | - - E1! - | D2 - E2 -" },
  { genre: "Electro", style: "Electro", name: "Pixel Breakdance", bpm: 126, score: "A1! - - A2 | - - A1 - | C2! - - A1 | - G1 - A2" },
  { genre: "Electro", style: "Electro", name: "Laser Telegraph", bpm: 132, score: "D2! - D2 | - F2 - | D2! - A1 | C2 - D2", triplet: true },
  { genre: "Electro", style: "Electro", name: "Mainframe Bounce", bpm: 129, score: "G1! - G1 - | - A#1 - G1 | - - G2! - | F1 - G1 D2" },
  { genre: "Electro", style: "Electro", name: "Ionic Patrol", bpm: 134, score: "B1! - - B1 | - D2 - B1 | E2! - B1 -" },
  // Breaks / Big Beat: bluesy, fat riffs with slides into the blue note.
  { genre: "Breaks", style: "Big Beat", name: "Rocket Sneakers", bpm: 130, score: "E1! - E1 G1> | A1 - E1! - | E2> D2 B1 - | G1! - A1> A#1" },
  { genre: "Breaks", style: "Big Beat", name: "Junkyard Swagger", bpm: 128, score: "A1! A1 - C2> | D2 - A1! - | A2!> G2 E2 - | D#2 - E2 C2" },
  { genre: "Breaks", style: "Big Beat", name: "Boombox Rodeo", bpm: 132, score: "D2! - D2 - | F2> G2 - D2 | - C3! - A2 | G2> F2 D2 -" },
  { genre: "Breaks", style: "Big Beat", name: "Fuzzbox Jamboree", bpm: 135, score: "G1! - A#1 | C2> C#2 D2! | G1 - F2 | D2> C2 A#1", triplet: true },
  { genre: "Breaks", style: "Big Beat", name: "Sunburnt Hustle", bpm: 126, score: "C2! - C2 D#2> | F2 - C2! - | A#1> C2 G1 -" },
  // Hardcore / Gabber: every step a hammer, accents everywhere.
  { genre: "Hardcore", style: "Gabber", name: "Fury Machine", bpm: 190, score: "A1! A1 A1! A1 | A1! A2 A1! A1 | A1! A1 A1! A1 | A#1! A1 E2! A1" },
  { genre: "Hardcore", style: "Gabber", name: "Bulldozer Chorus", bpm: 180, score: "D1! D1 D2! D1 | D1! D1 D2! D1 | D#1! D1 D2! D1 | D1! A1 D2! D1" },
  { genre: "Hardcore", style: "Gabber", name: "Steel Tsunami", bpm: 195, score: "E1! E2! E1! E2! | E1! E2! F1! E2! | E1! E2! E1! E2! | G1! F1! E1! E1!" },
  { genre: "Hardcore", style: "Gabber", name: "Hailstorm Waltz", bpm: 175, score: "C#1! C#1 C#2! | C#1! C#1 C#2! | C#1! D1 C#2! | G#1! C#1 C#2!", triplet: true },
  { genre: "Hardcore", style: "Gabber", name: "Jackhammer Saint", bpm: 200, score: "F1! F1! F2! F1 | F1! F#1! F2! F1 | F1! C2! F2! F1" },
  // Hardcore / Happy Hardcore: major-key bounce between root and octave.
  { genre: "Hardcore", style: "Happy Hardcore", name: "Bubblegum Orbit", bpm: 170, score: "- C2 C3 - | - C2 C3 - | - A1 A2 - | - G1 G2 -" },
  { genre: "Hardcore", style: "Happy Hardcore", name: "Candyfloss Sprint", bpm: 175, score: "- D2 D3 D2 | - D2 D3 F#2 | - G1 G2 G1 | - A1 A2 C#2" },
  { genre: "Hardcore", style: "Happy Hardcore", name: "Sherbet Skies", bpm: 168, score: "F2! A2 C3 | - F2 F3 | A#1! D2 F2 | - C2 C3", triplet: true },
  { genre: "Hardcore", style: "Happy Hardcore", name: "Pogo Fireworks", bpm: 178, score: "- E2 E3! E2 | - E2 E3! G#2 | - A1 A2! A1 | - B1 B2! D#2" },
  { genre: "Hardcore", style: "Happy Hardcore", name: "Lollipop Meteor", bpm: 172, score: "- G1 G2 G1 | - E1 E2 E1 | - C2 C3 D2" }
];

// src/la303/patterns.ts
var LA303_PATTERNS = Object.freeze(LA303_PATTERN_SCORES.map((p) => Object.freeze({
  genre: p.genre,
  style: p.style,
  name: p.name,
  bpm: p.bpm,
  triplet: p.triplet === true,
  steps: phrase(p.score, p.triplet === true, p.name)
})));
export {
  FIRMWARE,
  FREE_JP8000_SHA256,
  INSTRUMENTS,
  LA303_CONTROLS,
  LA303_OP,
  LA303_PATTERNS,
  LA303_PRESETS,
  LA303_RAM_NIBBLES,
  LS101_ID,
  LS101_INIT,
  LS101_KEYS,
  LS101_OP,
  LS101_PANEL,
  OVERLAPS,
  OfflineVaSynth,
  VaSynth,
  createOverlap,
  decodeLa303Memory,
  decodeLa303Status,
  decodeLs101Jacks,
  decodeLs101Pattern,
  decodeLs101Trace,
  describeFirmware,
  encodeLs101Jacks,
  encodeLs101Trace,
  identifyFirmware,
  isLa303Patch,
  isLa303Step,
  isLs101Message,
  isLs101Patch,
  jl8000,
  la303,
  la303Command,
  la303Control,
  la303Key,
  la303Memory,
  la303MemoryReply,
  la303Midi,
  la303Op,
  la303Patch,
  la303Pattern,
  la303StatusReply,
  ls101,
  ls101CV,
  ls101Command,
  ls101Control,
  ls101Midi,
  ls101Patch,
  ls101Pattern,
  phrase,
  vaccineB,
  validLa303Ram
};
