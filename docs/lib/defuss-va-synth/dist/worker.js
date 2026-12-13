// src/la303/protocol.ts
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
function valid(n, min, max) {
  return typeof n === "number" && Number.isInteger(n) && n >= min && n <= max;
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
function validLa303Ram(ram) {
  if (ram.length !== LA303_RAM_NIBBLES) return false;
  for (let i = 0; i < ram.length; i++) if (!valid(ram[i], 0, 15)) return false;
  return true;
}
function la303MemoryReply(ram) {
  return packet(LA303_OP.memoryReply, ram);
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
    render(left2, right2, offset, count) {
      const c = live();
      if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(count) || count < 0 || offset < 0 || offset + count > Math.min(left2.length, right2.length))
        throw new RangeError("Invalid stereo render range");
      for (let at = 0; at < count; at += 128) {
        const n = Math.min(128, count - at);
        const ptr = c.la_render(n);
        if (!pcm || pcm.buffer !== c.memory.buffer || pcm.byteOffset !== ptr) pcm = new Float32Array(c.memory.buffer, ptr, 128);
        const block2 = n === 128 ? pcm : pcm.subarray(0, n);
        left2.set(block2, offset + at);
        right2.set(block2, offset + at);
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
var LS101_KEYS = Object.keys(panel_default);
var LS101_INIT = Object.fromEntries(LS101_KEYS.map((k) => [k, panel_default[k].initial]));
var LS101_ID = [240, 125, 83, 49];
var LS101_OP = commands_default;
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
    render(left2, right2, offset, length) {
      check();
      if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 || offset + length > Math.min(left2.length, right2.length))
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
        left2.set(mono, offset + i);
        right2.set(mono, offset + i);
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

// src/jit/wasm.ts
function unsigned(value) {
  const out = [];
  value >>>= 0;
  do {
    const part = value & 127;
    value >>>= 7;
    out.push(value ? part | 128 : part);
  } while (value);
  return out;
}
var Bytes = class {
  data;
  length = 0;
  constructor(capacity = 1024) {
    this.data = new Uint8Array(capacity);
  }
  reserve(n) {
    if (this.length + n <= this.data.length) return;
    const grown = new Uint8Array(Math.max(2 * this.data.length, this.length + n));
    grown.set(this.data.subarray(0, this.length));
    this.data = grown;
  }
  byte(b) {
    this.reserve(1);
    this.data[this.length++] = b;
  }
  unsigned(value) {
    this.reserve(5);
    value >>>= 0;
    while (value >= 128) {
      this.data[this.length++] = value & 127 | 128;
      value >>>= 7;
    }
    this.data[this.length++] = value;
  }
  signed(value) {
    this.reserve(5);
    value |= 0;
    for (; ; ) {
      const part = value & 127;
      value >>= 7;
      if (value === 0 && !(part & 64) || value === -1 && part & 64) {
        this.data[this.length++] = part;
        return;
      }
      this.data[this.length++] = part | 128;
    }
  }
  append(bytes) {
    this.reserve(bytes.length);
    this.data.set(bytes, this.length);
    this.length += bytes.length;
  }
  view() {
    return this.data.subarray(0, this.length);
  }
};
var Body = class {
  // A 384-cycle ESP frame body is about 50 KB.
  out = new Bytes(1 << 16);
  locals = 0;
  local() {
    return this.locals++;
  }
  constant(value) {
    this.out.byte(65);
    this.out.signed(value);
  }
  get(local) {
    this.out.byte(32);
    this.out.unsigned(local);
  }
  set(local) {
    this.out.byte(33);
    this.out.unsigned(local);
  }
  tee(local) {
    this.out.byte(34);
    this.out.unsigned(local);
  }
  op(...ops) {
    for (const op of ops) this.out.byte(op);
  }
  memory(op, offset = 0, alignment = 2) {
    this.out.byte(op);
    this.out.byte(alignment);
    this.out.unsigned(offset);
  }
  load(address2, op = 40, align = 2) {
    this.constant(0);
    this.memory(op, address2, align);
  }
  save(address2, local, op = 54, align = 2) {
    this.constant(0);
    this.get(local);
    this.memory(op, address2, align);
  }
  assign(local, address2, op = 40, align = 2) {
    this.load(address2, op, align);
    this.set(local);
  }
  /** Sign-extend a value in the low bits of an i32. */
  sign(bits) {
    this.constant(32 - bits);
    this.op(116);
    this.constant(32 - bits);
    this.op(117);
  }
  /** Direct call to function `index` of the same module. */
  call(index) {
    this.out.byte(16);
    this.out.unsigned(index);
  }
};
function build(shared, bodies) {
  const code = new Bytes(bodies.reduce((n, body) => n + body.out.length + 16, 16));
  code.unsigned(bodies.length);
  for (const body of bodies) {
    const head = new Bytes();
    head.byte(1);
    head.unsigned(body.locals);
    head.byte(127);
    code.unsigned(head.length + body.out.length + 1);
    code.append(head.view());
    code.append(body.out.view());
    code.byte(11);
  }
  const out = new Bytes(code.length + 128);
  const section = (id2, content) => {
    out.byte(id2);
    out.unsigned(content.length);
    out.append(content);
  };
  out.append([0, 97, 115, 109, 1, 0, 0, 0]);
  section(1, [2, 96, 3, 127, 127, 127, 0, 96, 0, 0]);
  section(2, [2, 1, 101, 1, 109, 2, ...shared ? [3, 0, ...unsigned(65536)] : [0, 0], 1, 101, 1, 116, 0, 0]);
  section(3, [...unsigned(bodies.length), ...bodies.map(() => 1)]);
  section(7, [1, 3, 114, 117, 110, 0, ...unsigned(bodies.length)]);
  section(10, code.view());
  return out.data.slice(0, out.length);
}
var dispatchModules = /* @__PURE__ */ new Map();
function dispatch(functions) {
  const count = functions.length;
  let module = dispatchModules.get(count);
  if (!module) {
    const imports2 = [count];
    const body = [0];
    for (let i = 0; i < count; i++) {
      imports2.push(1, 101, 1, 65 + i, 0, 0);
      body.push(16, i);
    }
    body.push(11);
    const bytes = Uint8Array.from([
      0,
      97,
      115,
      109,
      1,
      0,
      0,
      0,
      1,
      4,
      1,
      96,
      0,
      0,
      2,
      ...unsigned(imports2.length),
      ...imports2,
      3,
      2,
      1,
      0,
      7,
      7,
      1,
      3,
      114,
      117,
      110,
      0,
      count,
      10,
      ...unsigned(body.length + 2),
      1,
      ...unsigned(body.length),
      ...body
    ]);
    module = new WebAssembly.Module(bytes);
    dispatchModules.set(count, module);
  }
  const imports = {};
  functions.forEach((f, i) => {
    imports[String.fromCharCode(65 + i)] = f;
  });
  return new WebAssembly.Instance(module, { e: imports }).exports.run;
}

// src/jit/esp.ts
var LT = 72;
var GE = 78;
var SELECT = 27;
var ADD = 106;
var SUB = 107;
var MUL = 108;
var AND = 113;
var OR = 114;
var XOR = 115;
var SHL = 116;
var SHR = 117;
var CYCLES = 384;
var REPLACES_IRAM_INPUT = /* @__PURE__ */ new Set([
  8,
  12,
  24,
  28,
  32,
  36,
  56,
  60,
  64,
  68,
  72,
  76,
  88,
  92,
  104,
  108,
  120,
  124
]);
var Core = class {
  constructor(emit, core, shared, memory, parameters = 0, live) {
    this.emit = emit;
    this.core = core;
    this.shared = shared;
    this.parameters = parameters;
    this.live = live;
    const e = emit;
    this.words = new Uint32Array(memory.buffer, core[7], CYCLES);
    this.offset = e.local();
    this.lastA = e.local();
    this.lastB = e.local();
    this.skip = e.local();
    this.last30 = e.local();
    this.a = e.local();
    this.b = e.local();
    this.address = e.local();
    e.assign(this.offset, core[6]);
    e.assign(this.lastA, core[1]);
    e.assign(this.lastB, core[2]);
    e.assign(this.skip, core[3]);
    e.assign(this.last30, core[4], 45, 0);
    this.accumulators = [8, 10].map((i) => {
      const pool = [e.local(), e.local(), e.local(), e.local()];
      e.assign(pool[0], core[i]);
      for (let j = 0; j < 3; j++) e.assign(pool[j + 1], core[i + 1] + 4 * j);
      return { current: pool[0], history: pool.slice(1), pool, accAt: core[i], histAt: core[i + 1] };
    });
  }
  emit;
  core;
  shared;
  parameters;
  live;
  accumulators;
  offset;
  lastA;
  lastB;
  last30;
  skip;
  stepsSinceCondition = 0;
  a;
  b;
  address;
  words;
  indexed(mem) {
    const e = this.emit;
    e.get(this.offset);
    e.constant(mem);
    e.op(ADD);
    e.constant(255);
    e.op(AND);
    e.constant(2);
    e.op(SHL);
  }
  /** Push clamp(se30(local), 24 bits): accumulator locals hold values reduced mod 2^30 only where observed. */
  sat(local) {
    const e = this.emit;
    e.get(local);
    e.sign(30);
    e.set(this.a);
    e.constant(-8388608);
    e.get(this.a);
    e.get(this.a);
    e.constant(-8388608);
    e.op(LT, SELECT);
    e.set(this.a);
    e.constant(8388607);
    e.get(this.a);
    e.get(this.a);
    e.constant(8388607);
    e.op(GE, SELECT);
  }
  storeIndexed(base, mem) {
    this.indexed(mem);
    this.emit.get(this.a);
    this.emit.memory(54, base);
  }
  // IRAM entries this segment has stored or loaded, by mem, and the local holding each value. Only this core's
  // own steps write its IRAM while the segment runs (the ERAM call reaches ERAM state only), so a later read of
  // the same entry reuses the local instead of loading again.
  iramValues = /* @__PURE__ */ new Map();
  /** Push IRAM entry mem. */
  readIram(mem) {
    const e = this.emit, known = this.iramValues.get(mem);
    if (known !== void 0) {
      e.get(known);
      return;
    }
    const v = e.local();
    this.indexed(mem);
    e.memory(40, this.core[0]);
    e.tee(v);
    this.iramValues.set(mem, v);
  }
  /** Store this.a to IRAM entry mem. */
  storeIram(mem) {
    const e = this.emit, v = e.local();
    this.storeIndexed(this.core[0], mem);
    e.get(this.a);
    e.set(v);
    this.iramValues.set(mem, v);
  }
  skipValue() {
    const e = this.emit;
    if (this.stepsSinceCondition >= 10) e.constant(0);
    else {
      e.get(this.skip);
      if (this.stepsSinceCondition) {
        e.constant(this.stepsSinceCondition);
        e.op(SHR);
      }
    }
  }
  step(pc, lastAUsed = true) {
    const e = this.emit, w = this.words[pc], slot = pc % 3;
    if (w) {
      const op = w >>> 16 & 124, mem = w >>> 10 & 255, shifted = w >>> 8 & 3, coef = w & 255;
      const A = this.accumulators[0], B = this.accumulators[1];
      let dest = 0, clear = false, shift = [7, 6, 5, 3][shifted];
      const known = !!this.live && !this.live[pc], gainValue = coef << 24 >> 24;
      const gain = () => {
        if (known) e.constant(gainValue);
        else e.load(this.parameters ? this.parameters + 2 * pc : this.core[7] + 4 * pc, 44, 0);
      };
      const doublePrecision = op === 52 && mem >= 192 && (mem & 15) === 6;
      const zeroProduct = known && gainValue === 0 && op !== 48 && !doublePrecision;
      const inputUnused = zeroProduct && !lastAUsed && (op < 8 || op === 16 || op === 20 || op === 32 || op === 36 || op >= 96 && op < 128 && !(op & 8));
      const readsRam = !REPLACES_IRAM_INPUT.has(op) && !(op === 48 && coef & 4) && !(op === 52 && (mem >= 160 && mem < 176 || mem >= 192 && ((mem & 15) === 6 || (mem & 15) >= 10)));
      if (readsRam && !inputUnused) {
        if (mem >= 1 && mem <= 4) e.constant([0, 16, 1024, 65536, 4194304][mem]);
        else this.readIram(mem);
        e.set(this.a);
      }
      const pipe2 = (acc2) => acc2.history[slot];
      const saturated = (acc2) => {
        this.sat(pipe2(acc2));
        e.set(this.a);
      };
      const iram = () => this.storeIram(mem);
      let customGain = false;
      switch (op) {
        case 0:
        case 4:
        case 16:
        case 20:
          dest = op & 16 ? 1 : 0;
          clear = (op & 4) !== 0;
          break;
        case 8:
        case 12:
        case 24:
        case 28:
        case 88:
        case 92:
          dest = op === 92 || op < 32 && (op & 16) !== 0 ? 1 : 0;
          clear = op < 32;
          saturated(op & 4 ? B : A);
          iram();
          break;
        case 32:
        case 36:
          dest = shifted >> 1;
          clear = op === 36;
          shift = shifted & 1 ? 6 : 7;
          if (!inputUnused) {
            this.indexed(mem);
            e.memory(40, this.shared[0]);
            e.set(this.a);
          }
          break;
        case 48: {
          dest = coef >> 1 & 1;
          clear = !(coef & 1);
          const special = (coef & 28) === 28;
          if (coef & 4) {
            saturated(this.accumulators[dest]);
            if (special) {
              e.constant(8388607);
              e.constant(-8388608);
              e.get(this.a);
              e.constant(0);
              e.op(GE, SELECT);
              e.set(this.a);
            }
            iram();
          }
          const index = coef >> 5;
          if (index === 6) {
            e.load(this.shared[3]);
            e.constant(11);
            e.op(SHL);
            e.constant(8388607);
            e.op(AND);
          } else e.load(this.shared[2] + 4 * (index === 7 ? 5 : index));
          e.set(this.b);
          if (coef & 8 && !special) {
            e.constant(0);
            e.get(this.b);
            e.op(SUB);
            e.set(this.b);
          }
          if (coef & 16 && !special) {
            e.get(this.b);
            e.constant(8388607);
            e.op(AND);
            e.constant(-1);
            e.op(XOR);
            e.set(this.address);
            e.get(this.address);
            e.constant(8388607);
            e.op(AND);
            e.get(this.address);
            e.get(this.b);
            e.constant(0);
            e.op(GE, SELECT);
            e.set(this.b);
          }
          e.get(this.b);
          e.set(this.lastB);
          e.get(this.b);
          e.constant(16);
          e.op(SHR, 192);
          e.set(this.b);
          customGain = true;
          break;
        }
        case 52: {
          if (mem >= 160 && mem < 176) {
            e.constant(0);
            this.sat(pipe2(mem & 1 ? B : A));
            e.memory(54, this.shared[2] + 4 * (mem >> 1 & 7));
            this.readIram(mem);
            e.set(this.a);
          }
          if (mem >= 192) {
            dest = mem >> 5 & 1;
            clear = (mem & 16) !== 0;
            const reg = this.accumulators[dest];
            switch (mem & 15) {
              case 6:
                e.get(this.lastA);
                e.constant(7);
                e.op(SHR);
                e.set(this.a);
                e.get(this.lastB);
                e.constant(9);
                e.op(SHR);
                e.constant(127);
                e.op(AND);
                gain();
                e.get(this.last30);
                e.op(SELECT);
                e.set(this.b);
                customGain = true;
                break;
              case 7:
                e.constant(0);
                e.get(pipe2(reg));
                e.sign(30);
                e.memory(54, this.shared[3]);
                break;
              case 10:
              case 11:
                e.constant(0);
                this.sat(pipe2(reg));
                e.memory(54, (mem & 15) === 10 ? this.shared[1] : this.shared[5]);
                this.readIram(mem);
                e.set(this.a);
                break;
              case 12:
              case 13:
              case 14:
              case 15:
                e.assign(this.a, this.shared[4]);
                this.storeIram(mem | 240);
                break;
            }
          }
          break;
        }
        case 56:
        case 60:
          saturated(op === 56 ? A : B);
          this.storeIndexed(this.shared[0], mem);
          break;
        case 64:
        case 68:
          e.get(pipe2(A));
          e.sign(24);
          e.set(this.a);
          iram();
          clear = op === 68;
          break;
        case 72:
        case 76:
          saturated(A);
          e.constant(0);
          e.get(this.a);
          e.get(this.a);
          e.constant(0);
          e.op(LT, SELECT);
          e.set(this.a);
          iram();
          clear = op === 76;
          break;
        case 80:
          clear = true;
          break;
        case 96:
        case 100:
        case 112:
        case 116:
          if (!inputUnused) {
            e.get(this.a);
            e.constant(-1);
            e.op(XOR);
            e.constant(8388607);
            e.op(AND);
            e.set(this.a);
          }
          clear = (op & 4) !== 0;
          break;
        case 104:
        case 108:
        case 120:
        case 124:
          saturated(A);
          iram();
          e.get(this.a);
          e.constant(-1);
          e.op(XOR);
          e.get(this.a);
          e.get(this.a);
          e.constant(0);
          e.op(op & 16 ? LT : GE, SELECT);
          e.constant(8388607);
          e.op(AND);
          e.set(this.a);
          clear = (op & 4) !== 0;
          break;
      }
      if (!inputUnused) {
        if (this.stepsSinceCondition < 10) {
          e.constant(0);
          e.get(this.a);
          e.get(this.skip);
          e.constant(1 << this.stepsSinceCondition);
          e.op(AND, SELECT);
          e.set(this.a);
        }
        e.get(this.a);
        e.set(this.lastA);
      }
      e.constant(op === 48 ? 1 : 0);
      e.set(this.last30);
      const acc = this.accumulators[dest];
      const old = acc.current;
      const next = acc.pool.find((x) => x !== acc.history[(slot + 1) % 3] && x !== acc.history[(slot + 2) % 3]);
      if (zeroProduct) {
        if (clear) {
          e.constant(0);
          e.set(next);
          acc.current = next;
        }
      } else {
        if (!clear) e.get(old);
        e.get(this.a);
        const k = Math.log2(gainValue);
        if (known && !customGain && Number.isInteger(k) && !this.parameters) {
          if (k > shift) {
            e.constant(k - shift);
            e.op(SHL);
          } else if (k < shift) {
            e.constant(shift - k);
            e.op(SHR);
          }
        } else {
          if (customGain) e.get(this.b);
          else gain();
          e.op(MUL);
          if (this.parameters) e.load(this.parameters + 2 * pc + 1, 45, 0);
          else e.constant(shift);
          e.op(SHR);
        }
        if (!clear) e.op(ADD);
        e.set(next);
        acc.current = next;
      }
      if (op === 80) {
        this.skipValue();
        e.constant(1);
        e.op(SHR);
        e.constant(960);
        e.constant(48);
        e.get(next);
        e.sign(30);
        e.constant(0);
        e.op(LT, SELECT, OR);
        e.set(this.skip);
        this.stepsSinceCondition = -1;
      }
    }
    this.stepsSinceCondition++;
    for (const a of this.accumulators) a.history[slot] = a.current;
  }
  finish() {
    const e = this.emit;
    const store = (address2, local) => {
      e.constant(0);
      e.get(local);
      e.sign(30);
      e.memory(54, address2);
    };
    for (const a of this.accumulators) {
      store(a.accAt, a.current);
      for (let i = 0; i < 3; i++) store(a.histAt + 4 * i, a.history[i]);
    }
    this.skipValue();
    e.set(this.skip);
    e.save(this.core[3], this.skip);
    e.save(this.core[1], this.lastA);
    e.save(this.core[2], this.lastB);
    e.save(this.core[4], this.last30, 58, 0);
    e.constant(0);
    e.constant(CYCLES);
    e.memory(54, this.core[5]);
  }
};
var EQ = 70;
var NE = 71;
var LE_U = 77;
var SHR_U = 118;
var IF = 4;
var ELSE = 5;
var END = 11;
var VOID = 64;
function eramCycle(s, ctrl, pc) {
  const stage = pc - s.start;
  const event = { start: false, add: 0, commit: false, latch: false };
  if (!s.activeNext && ctrl & 24) {
    s.activeNext = true;
    s.start = pc;
    event.start = true;
  } else if (s.activeNext && stage > 0 && stage <= 4) event.add = ctrl << (stage - 1) * 5;
  if (s.activeCurrent && pc === s.commit) {
    s.activeCurrent = false;
    event.commit = true;
  }
  if (s.activeNext && !event.start && stage === 5) {
    s.activeCurrent = true;
    s.commit = s.start + 10 & 65535;
    s.activeNext = false;
    event.latch = true;
  }
  return event;
}
function eramAddresses(desc) {
  return {
    raw: desc[37],
    data: desc[38],
    pos: desc[39],
    eff: desc[40],
    imm: desc[41],
    high: desc[42],
    wln: desc[43],
    commit: desc[44],
    start: desc[45],
    modeC: desc[46],
    modeN: desc[47],
    activeN: desc[33],
    activeC: desc[34],
    readLatch: desc[28],
    writeLatch: desc[29],
    varOffset: desc[27],
    mask: (1 << desc[31]) - 1
  };
}
function readEramControl(memory, at) {
  const u8 = new Uint8Array(memory.buffer), view = new DataView(memory.buffer);
  return { activeNext: u8[at.activeN] !== 0, start: view.getUint16(at.start, true), activeCurrent: u8[at.activeC] !== 0, commit: view.getUint16(at.commit, true) };
}
var StaticEram = class {
  constructor(e, at, s) {
    this.e = e;
    this.at = at;
    this.s = s;
    this.imm = e.local();
    this.modeN = e.local();
    this.modeC = e.local();
    this.eff = e.local();
    this.high = e.local();
    this.wln = e.local();
    e.assign(this.imm, at.imm);
    e.assign(this.modeN, at.modeN, 45, 0);
    e.assign(this.modeC, at.modeC, 45, 0);
    e.assign(this.eff, at.eff);
    e.assign(this.high, at.high);
    e.assign(this.wln, at.wln);
  }
  e;
  at;
  s;
  imm;
  modeN;
  modeC;
  eff;
  high;
  wln;
  started = false;
  added = false;
  latched = false;
  tick(ctrl, pc) {
    const e = this.e, event = eramCycle(this.s, ctrl, pc);
    if (event.start) {
      this.started = true;
      e.constant(ctrl);
      e.set(this.modeN);
      e.constant(0);
      e.set(this.imm);
    }
    if (event.add) {
      this.added = true;
      e.get(this.imm);
      e.constant(event.add);
      e.op(ADD);
      e.set(this.imm);
    }
    if (event.commit) {
      e.get(this.modeC);
      e.constant(16);
      e.op(EQ, IF, VOID);
      this.address();
      e.get(this.wln);
      this.crunch();
      e.load(this.at.raw, 45, 0);
      e.op(SELECT);
      e.memory(54, this.at.data);
      e.op(ELSE);
      e.constant(0);
      this.address();
      e.memory(40, this.at.data);
      e.sign(24);
      e.memory(54, this.at.readLatch);
      e.op(END);
    }
    if (event.latch) {
      this.latched = true;
      e.get(this.modeN);
      e.set(this.modeC);
      e.assign(this.wln, this.at.writeLatch);
      e.get(this.modeN);
      e.constant(24);
      e.op(EQ, IF, VOID);
      e.load(this.at.pos);
      e.load(this.at.varOffset);
      e.constant(12);
      e.op(SHR, ADD);
      e.get(this.imm);
      e.constant(1);
      e.op(SHR_U);
      e.constant(1);
      e.op(AND, ADD);
      e.set(this.eff);
      e.get(this.imm);
      e.constant(256);
      e.op(AND);
      e.set(this.high);
      e.op(ELSE);
      e.load(this.at.pos);
      e.get(this.imm);
      e.op(ADD);
      e.set(this.eff);
      e.op(END);
      e.get(this.high);
      e.op(IF, VOID);
      e.get(this.eff);
      e.constant(262144);
      e.constant(786432);
      e.load(this.at.pos);
      e.constant(16384);
      e.op(LE_U, SELECT, ADD);
      e.set(this.eff);
      e.op(END);
    }
  }
  address() {
    const e = this.e;
    e.get(this.eff);
    e.constant(this.at.mask);
    e.op(AND);
    e.constant(2);
    e.op(SHL);
  }
  /** Push crunch(writeLatchNext): the 16-bit ERAM compression keeps 22, 24, 26 or 28 high bits. */
  crunch() {
    const e = this.e;
    e.get(this.wln);
    e.constant(4294966272 | 0);
    e.constant(4294967040 | 0);
    e.constant(4294967232 | 0);
    e.constant(4294967280 | 0);
    this.differs(5);
    e.op(SELECT);
    this.differs(3);
    e.op(SELECT);
    this.differs(1);
    e.op(SELECT);
    e.op(AND);
  }
  /** ((x << k) & 0xc00000) != ((x >> 1) & 0x400000) * 3 */
  differs(k) {
    const e = this.e;
    e.get(this.wln);
    e.constant(k);
    e.op(SHL);
    e.constant(12582912);
    e.op(AND);
    e.get(this.wln);
    e.constant(1);
    e.op(SHR);
    e.constant(4194304);
    e.op(AND);
    e.constant(3);
    e.op(MUL);
    e.op(NE);
  }
  finish(entry) {
    const e = this.e, at = this.at, s = this.s;
    const flag = (address2, value) => {
      e.constant(0);
      e.constant(value ? 1 : 0);
      e.memory(58, address2, 0);
    };
    if (s.activeNext !== entry.activeNext) flag(at.activeN, s.activeNext);
    if (s.activeCurrent !== entry.activeCurrent) flag(at.activeC, s.activeCurrent);
    if (this.started) {
      e.constant(0);
      e.constant(s.start);
      e.memory(59, at.start, 1);
      e.save(at.modeN, this.modeN, 58, 0);
    }
    if (this.started || this.added) e.save(at.imm, this.imm);
    if (this.latched) {
      e.constant(0);
      e.constant(s.commit);
      e.memory(59, at.commit, 1);
      e.save(at.modeC, this.modeC, 58, 0);
      e.save(at.eff, this.eff);
      e.save(at.high, this.high);
      e.save(at.wln, this.wln);
    }
  }
};
function compile(memory, desc, tick, start2, end, entry, live) {
  const shared = desc.subarray(24);
  const words = [desc.subarray(0, 12), desc.subarray(12, 24)].map((core) => new Uint32Array(memory.buffer, core[7], CYCLES));
  for (const program of words) {
    for (const word of program.subarray(start2, end)) {
      const op = word >>> 16 & 124, mem = word >>> 10 & 255;
      if (op === 52 && mem >= 192 && (mem & 15) < 4) return null;
    }
  }
  const lastAUsed = words.map((program) => {
    const used = Array.from({ length: end }, () => true);
    let next = true;
    for (let pc = end - 1; pc >= start2; pc--) {
      used[pc] = next;
      const w = program[pc];
      if (w) next = (w >>> 16 & 124) === 52 && (w >>> 10 & 255) >= 192 && (w >>> 10 & 15) === 6;
    }
    return used;
  });
  const segment = (eram, finish) => {
    const emit = new Body();
    const cores = [
      new Core(emit, desc.subarray(0, 12), shared, memory, desc[35], live?.subarray(0, CYCLES)),
      new Core(emit, desc.subarray(12, 24), shared, memory, desc[36], live?.subarray(CYCLES))
    ];
    for (let pc = start2; pc < end; pc++) {
      eram(emit, cores[1].words[pc] >>> 23 & 31, pc);
      cores[1].step(pc, lastAUsed[1][pc]);
      cores[0].step(pc, lastAUsed[0][pc]);
    }
    cores[0].finish();
    cores[1].finish();
    finish?.(emit);
    return emit;
  };
  const bodies = [];
  if (!shared[7]) bodies.push(segment(() => {
  }));
  else {
    if (!entry) throw new Error("ERAM segment without a predicted entry state");
    const at = eramAddresses(desc);
    let scheduled;
    bodies.push(segment(
      (emit, ctrl, pc) => {
        scheduled ??= new StaticEram(emit, at, { ...entry });
        scheduled.tick(ctrl, pc);
      },
      () => scheduled.finish(entry)
    ));
    bodies.push(segment((emit, ctrl, pc) => {
      if (!(ctrl & 24)) {
        emit.load(shared[9], 45, 0);
        emit.load(shared[10], 45, 0);
        emit.op(OR, IF, VOID);
      }
      emit.constant(shared[6]);
      emit.constant(ctrl);
      emit.constant(pc);
      emit.op(16, 0);
      if (!(ctrl & 24)) emit.op(END);
    }));
    const guard = new Body();
    const test = (address2, value, op, align) => {
      guard.load(address2, op, align);
      guard.constant(value);
      guard.op(EQ);
    };
    test(at.activeN, +entry.activeNext, 45, 0);
    test(at.activeC, +entry.activeCurrent, 45, 0);
    guard.op(AND);
    if (entry.activeNext) {
      test(at.start, entry.start, 47, 1);
      guard.op(AND);
    }
    if (entry.activeCurrent) {
      test(at.commit, entry.commit, 47, 1);
      guard.op(AND);
    }
    guard.op(IF, VOID);
    guard.call(1);
    guard.op(ELSE);
    guard.call(2);
    guard.op(END);
    bodies.push(guard);
  }
  const sharedMemory = typeof SharedArrayBuffer !== "undefined" && memory.buffer instanceof SharedArrayBuffer;
  const bytes = build(sharedMemory, bodies);
  const module = new WebAssembly.Module(bytes);
  const instance = new WebAssembly.Instance(module, { e: { m: memory, t: tick } });
  return { run: instance.exports.run, bytes: bytes.length };
}
function predictEram(program, live) {
  const state = { ...live }, entries = [];
  for (let frame = 0; frame < 2; frame++) {
    for (let pc = 0; pc < CYCLES; pc++) {
      if (frame && pc % SEGMENT === 0) entries.push({ ...state });
      eramCycle(state, program[pc] >>> 23 & 31, pc);
    }
  }
  return entries;
}
function structuralWord(w) {
  if (w === 0 || (w >>> 16 & 124) === 48) return w;
  return (w & ~255 | 2147483648) >>> 0;
}
function signatureWord(w, live) {
  return live ? structuralWord(w) : w;
}
var SEGMENT = 384;
function createEspJit(timing = "cycle") {
  const desktop = timing === "desktop";
  let compiled = 0, unsupported = 0, generatedBytes = 0, compileMs = 0, cacheHits = 0;
  let retiredCompiledFrames = 0, retiredInterpretedFrames = 0;
  const live = /* @__PURE__ */ new Map();
  function read(memory, address2) {
    return new Uint32Array(memory.buffer, address2, 2);
  }
  return {
    options: {
      defussEspDesktop: desktop,
      defussEspCompile(memory, address2, tick) {
        const desc = new Uint32Array(memory.buffer, address2, 50);
        let chips = live.get(memory);
        if (!chips) {
          chips = /* @__PURE__ */ new Map();
          live.set(memory, chips);
        }
        const key = desc[32], previous = chips.get(key);
        const first = new Uint32Array(memory.buffer, desc[7], CYCLES);
        const second = new Uint32Array(memory.buffer, desc[19], CYCLES);
        const edits = new Uint8Array(memory.buffer, desc[48], 2 * CYCLES), liveFlags = new Uint8Array(2 * CYCLES);
        for (let i = 0; i < 2 * CYCLES; i++) liveFlags[i] = desktop || edits[i] ? 1 : 0;
        const signature = new Uint32Array(4 * CYCLES);
        for (let i = 0; i < CYCLES; i++) {
          signature[i] = signatureWord(first[i], liveFlags[i]);
          signature[CYCLES + i] = signatureWord(second[i], liveFlags[CYCLES + i]);
          signature[2 * CYCLES + i] = liveFlags[i];
          signature[3 * CYCLES + i] = liveFlags[CYCLES + i];
        }
        const publish = (run2) => {
          new Uint8Array(memory.buffer, desc[49], 2 * CYCLES).set(run2 ? liveFlags : liveFlags.fill(1));
          return run2;
        };
        if (previous && signature.every((v, i) => v === previous.signature[i])) {
          cacheHits++;
          return publish(previous.run);
        }
        const start2 = performance.now(), segments = [];
        const entries = desc[31] ? predictEram(second, readEramControl(memory, eramAddresses(desc))) : [];
        for (let offset = 0; offset < CYCLES; offset += SEGMENT) {
          const entry = entries[offset / SEGMENT];
          const words = new Uint32Array(4 * SEGMENT + 4);
          for (let q = 0; q < 4; q++) words.set(signature.subarray(q * CYCLES + offset, q * CYCLES + offset + SEGMENT), q * SEGMENT);
          if (entry) words.set([+entry.activeNext, entry.activeNext ? entry.start : 0, +entry.activeCurrent, entry.activeCurrent ? entry.commit : 0], 4 * SEGMENT);
          const old = previous?.segments[offset / SEGMENT];
          if (old && words.every((word, i) => word === old.signature[i])) {
            segments.push(old);
            continue;
          }
          const result = compile(memory, desc, tick, offset, offset + SEGMENT, entry, desktop ? void 0 : liveFlags);
          if (result) {
            compiled++;
            generatedBytes += result.bytes;
          }
          segments.push({ signature: words, run: result?.run ?? null });
        }
        const run = segments.some((s) => !s.run) ? null : segments.length === 1 ? segments[0].run : dispatch(segments.map((s) => s.run));
        if (!run) {
          unsupported++;
          if (desktop) throw new Error("Desktop ESP execution does not support a program with delayed jumps");
        }
        chips.set(key, { signature, run, segments });
        compileMs += performance.now() - start2;
        return publish(run);
      },
      defussEspRelease(memory, address2) {
        const chips = live.get(memory);
        if (!chips || !chips.delete(address2)) return;
        if (!chips.size) live.delete(memory);
        const counts = read(memory, address2);
        retiredCompiledFrames += counts[0];
        retiredInterpretedFrames += counts[1];
      }
    },
    get stats() {
      let compiledFrames = retiredCompiledFrames, interpretedFrames = retiredInterpretedFrames;
      for (const [memory, chips] of live) for (const address2 of chips.keys()) {
        const counters = read(memory, address2);
        compiledFrames += counters[0];
        interpretedFrames += counters[1];
      }
      return { compiled, unsupported, generatedBytes, compileMs, cacheHits, compiledFrames, interpretedFrames };
    }
  };
}

// src/jit/dsp563.ts
var I32 = 127;
var I64 = 126;
var MASK56 = 0xffffffffffffffn;
var IF2 = 4;
var ELSE2 = 5;
var END2 = 11;
var BR = 12;
var BR_IF = 13;
var RETURN = 15;
var CALL = 16;
var RETURN_CALL = 18;
var BLOCK = 2;
var LOOP = 3;
var VOID2 = 64;
var SELECT2 = 27;
var LOCAL_TEE = 34;
var I32_EQZ = 69;
var I32_EQ = 70;
var I32_NE = 71;
var I32_LT_S = 72;
var I32_LT_U = 73;
var I32_GT_U = 75;
var I32_LE_S = 76;
var I32_GE_U = 79;
var I64_EQZ = 80;
var I64_NE = 82;
var I64_LT_S = 83;
var I64_GT_S = 85;
var I64_GT_U = 86;
var I32_ADD = 106;
var I32_SUB = 107;
var I32_AND = 113;
var I32_OR = 114;
var I32_XOR = 115;
var I32_SHL = 116;
var I32_SHR_S = 117;
var I32_SHR_U = 118;
var I64_ADD = 124;
var I64_SUB = 125;
var I64_MUL = 126;
var I64_AND = 131;
var I64_OR = 132;
var I64_XOR = 133;
var I64_SHL = 134;
var I64_SHR_S = 135;
var I64_SHR_U = 136;
var I32_WRAP = 167;
var I64_EXTEND_S = 172;
var I64_EXTEND_U = 173;
var LOAD32 = 40;
var LOAD64 = 41;
var LOAD8U = 45;
var STORE32 = 54;
var STORE64 = 55;
var STORE8 = 58;
var C = 1;
var V = 2;
var Z = 4;
var N = 8;
var U = 16;
var E = 32;
var L = 64;
var S = 128;
var SR_S1 = 2048;
function signed(out, value) {
  for (; ; ) {
    const part = Number(value & 127n);
    value >>= 7n;
    if (value === 0n && !(part & 64) || value === -1n && part & 64) {
      out.push(part);
      return;
    }
    out.push(part | 128);
  }
}
function signed32(out, value) {
  for (; ; ) {
    const part = value & 127;
    value >>= 7;
    if (value === 0 && !(part & 64) || value === -1 && part & 64) {
      out.push(part);
      return;
    }
    out.push(part | 128);
  }
}
function unsigned32(out, value) {
  value >>>= 0;
  while (value > 127) {
    out.push(value & 127 | 128);
    value >>>= 7;
  }
  out.push(value);
}
var Fn = class {
  constructor(params = 1) {
    this.params = params;
  }
  params;
  bytes = [];
  types = [];
  /** Bytes of another function body spliced in at `insertAt` when encoding, without copying them here. */
  inserted = [];
  insertAt = 0;
  local(type) {
    this.types.push(type);
    return this.params + this.types.length - 1;
  }
  i32(value) {
    this.bytes.push(65);
    signed32(this.bytes, value | 0);
  }
  i64(value) {
    this.bytes.push(66);
    const v = BigInt.asIntN(64, value);
    if (v >= -0x80000000n && v <= 0x7fffffffn) signed32(this.bytes, Number(v));
    else signed(this.bytes, v);
  }
  get(local) {
    this.bytes.push(32);
    unsigned32(this.bytes, local);
  }
  set(local) {
    this.bytes.push(33);
    unsigned32(this.bytes, local);
  }
  tee(local) {
    this.bytes.push(LOCAL_TEE);
    unsigned32(this.bytes, local);
  }
  op(...ops) {
    for (const o of ops) this.bytes.push(o);
  }
  /** Access at an absolute address (op is a load or store opcode). */
  mem(op, address2) {
    const align = op === LOAD64 || op === STORE64 ? 3 : op === LOAD8U || op === STORE8 ? 0 : 2;
    this.bytes.push(op, align);
    unsigned32(this.bytes, address2);
  }
  load(op, address2, local) {
    this.i32(0);
    this.mem(op, address2);
    this.set(local);
  }
  store(op, address2, local) {
    this.i32(0);
    this.get(local);
    this.mem(op, address2);
  }
  /** Locals as runs of equal type, then the body. */
  encode() {
    const runs = [];
    for (const type of this.types) {
      const last = runs[runs.length - 1];
      if (last && last[1] === type) last[0]++;
      else runs.push([1, type]);
    }
    const head = [];
    unsigned32(head, runs.length);
    for (const [count, type] of runs) {
      unsigned32(head, count);
      head.push(type);
    }
    const size = [];
    unsigned32(size, head.length + this.bytes.length + this.inserted.length + 1);
    return { size, head, body: [this.bytes.slice(0, this.insertAt), this.inserted, this.bytes.slice(this.insertAt)] };
  }
};
function moduleBytes(fn, shared, links = 0, backedge = false) {
  const section = (id2, content) => [id2, ...unsigned(content.length)].concat(content);
  const memory = shared ? [3, 0, ...unsigned(65536)] : [0, 0];
  const { size, head, body } = fn.encode();
  const bodyLength = body.reduce((n, part) => n + part.length, 0);
  const code = 1 + size.length + head.length + bodyLength + 1;
  const imports = [...unsigned(1 + links + (backedge ? 1 : 0)), 1, 101, 1, 109, 2, ...memory];
  for (let i = 0; i < links; i++) {
    const name = [..."f" + i].map((c) => c.charCodeAt(0));
    imports.push(1, 101, name.length, ...name, 0, 0);
  }
  if (backedge) imports.push(1, 101, 1, 98, 0, 1);
  const prefix = [0, 97, 115, 109, 1, 0, 0, 0].concat(
    section(1, [2, 96, 2, I32, I32, 1, I32, 96, 3, I32, I32, I32, 1, I32]),
    section(2, imports),
    section(3, [1, 0]),
    section(7, [1, 3, 114, 117, 110, 0, ...unsigned(links + (backedge ? 1 : 0))]),
    [10],
    unsigned(code),
    [1],
    size,
    head
  );
  const out = new Uint8Array(prefix.length + bodyLength + 1);
  out.set(prefix);
  let at = prefix.length;
  for (const part of body) {
    out.set(part, at);
    at += part.length;
  }
  out[out.length - 1] = END2;
  return out;
}
var INLINE = /* @__PURE__ */ new Set([9, 10, 11, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27]);
var EXTENDED = /* @__PURE__ */ new Set([7, 8, 20, 21, 23, 25, 27]);
var isJump = (kind) => kind !== 0 && !INLINE.has(kind);
var Block = class {
  constructor(d, view, start2, words) {
    this.d = d;
    this.view = view;
    this.start = start2;
    this.words = words;
    this.s1 = (view.getUint32(d.sr, true) & SR_S1) !== 0;
    const bank = (name) => {
      const locals = Array.from({ length: 8 }, () => this.f.local(I32));
      return new Proxy(locals, { get: (t, key) => {
        if (typeof key === "string" && /^[0-7]$/.test(key)) this.used.add(name + key);
        return Reflect.get(t, key);
      } });
    };
    this.r = bank("r");
    this.n = bank("n");
  }
  d;
  view;
  start;
  words;
  f = new Fn(2);
  // (budget, instructions already run by the regions that tail-called this one)
  /** Register groups the block reads or writes; only these are loaded and stored. */
  used = /* @__PURE__ */ new Set();
  regs = {
    x0: this.f.local(I32),
    x1: this.f.local(I32),
    y0: this.f.local(I32),
    y1: this.f.local(I32),
    a: this.f.local(I64),
    b: this.f.local(I64),
    sr: this.f.local(I32),
    alu: this.f.local(I64),
    ab: this.f.local(I32),
    dirty: this.f.local(I32),
    sp: this.f.local(I32),
    sc: this.f.local(I32),
    lc: this.f.local(I32)
  };
  get x0() {
    this.used.add("x");
    return this.regs.x0;
  }
  get x1() {
    this.used.add("x");
    return this.regs.x1;
  }
  get y0() {
    this.used.add("y");
    return this.regs.y0;
  }
  get y1() {
    this.used.add("y");
    return this.regs.y1;
  }
  get a() {
    this.used.add("a");
    return this.regs.a;
  }
  get b() {
    this.used.add("b");
    return this.regs.b;
  }
  get sr() {
    this.used.add("sr");
    return this.regs.sr;
  }
  get alu() {
    this.used.add("ccr");
    return this.regs.alu;
  }
  get ab() {
    this.used.add("ccr");
    return this.regs.ab;
  }
  get dirty() {
    this.used.add("ccr");
    return this.regs.dirty;
  }
  get sp() {
    this.used.add("stack");
    return this.regs.sp;
  }
  get sc() {
    this.used.add("stack");
    return this.regs.sc;
  }
  get lc() {
    this.used.add("lc");
    return this.regs.lc;
  }
  done = this.f.local(I32);
  pcOut = this.f.local(I32);
  /** 1 when a block's words no longer match P memory. */
  codeChanged = this.f.local(I32);
  r;
  n;
  agu = /* @__PURE__ */ new Map();
  t32 = [];
  t64 = [];
  used32 = 0;
  used64 = 0;
  writes = { x: false, y: false, a: false, b: false, ccr: false, stack: false, lc: false, r: /* @__PURE__ */ new Set(), n: /* @__PURE__ */ new Set() };
  /** The current instruction wrote memory that can hold this region's code (bridged P); reset per instruction. */
  writesMemory = false;
  /** 1 once a memory or stack write of this call changed a value; the epilogue reports it to the polling tracker. */
  wrote = this.f.local(I32);
  wroteAny = false;
  /** Scale-up mode (SR S1) as compiled; the entry guard requires it unchanged. */
  s1;
  /** Back-edge hook call sites: where their register stores go once the region's writes are known. */
  backedges = [];
  /** Function index of the imported back-edge hook, or -1 when backward short Bcc stays with the fast loop. */
  backedgeHook = -1;
  /** Scratch locals, recycled per instruction. */
  tmp32() {
    if (this.used32 === this.t32.length) this.t32.push(this.f.local(I32));
    return this.t32[this.used32++];
  }
  tmp64() {
    if (this.used64 === this.t64.length) this.t64.push(this.f.local(I64));
    return this.t64[this.used64++];
  }
  resetTemps() {
    this.used32 = this.used64 = 0;
  }
  /** Address-modifier constants for Rn as compiled; the prologue checks they still hold. Bit-reverse is refused. */
  aguOf(i) {
    let g = this.agu.get(i);
    if (!g) {
      const m = this.view.getUint32(this.d.m + 4 * i, true), t = m & 65535;
      g = {
        m,
        mask: this.view.getUint32(this.d.mMask + 4 * i, true),
        modulo: this.view.getUint32(this.d.mModulo + 4 * i, true),
        mode: t === 65535 ? "linear" : t <= 32767 ? "modulo" : "wrap",
        lm: -1,
        lmask: -1,
        lmod: -1
      };
      if (g.mode === "modulo") {
        g.lm = this.f.local(I32);
        g.lmask = this.f.local(I32);
        g.lmod = this.f.local(I32);
      }
      this.agu.set(i, g);
    }
    return (g.m & 65535) === 0 ? null : g;
  }
};
function aguUpdate(k, i, add, nLocal, out) {
  const f = k.f, g = k.aguOf(i);
  const op = add ? I32_ADD : I32_SUB;
  const step = () => nLocal === null ? f.i32(1) : f.get(nLocal);
  if (g.mode === "linear") {
    f.get(k.r[i]);
    step();
    f.op(op);
    f.i32(16777215);
    f.op(I32_AND);
    f.set(out);
    return;
  }
  if (g.mode === "wrap") {
    const temp = k.tmp32();
    f.get(k.r[i]);
    f.i32(g.mask);
    f.op(I32_AND);
    f.set(temp);
    f.get(k.r[i]);
    f.get(temp);
    f.op(I32_XOR);
    f.get(temp);
    step();
    f.op(op);
    f.i32(g.mask);
    f.op(I32_AND);
    f.op(I32_OR);
    f.set(out);
    return;
  }
  const n = k.tmp32(), lower = k.tmp32(), mod = k.tmp32();
  step();
  f.i32(8);
  f.op(I32_SHL);
  f.i32(8);
  f.op(I32_SHR_S);
  f.set(n);
  f.get(k.r[i]);
  f.get(g.lmask);
  f.i32(-1);
  f.op(I32_XOR);
  f.op(I32_AND);
  f.set(lower);
  f.get(k.r[i]);
  f.get(n);
  f.op(op);
  f.set(out);
  f.get(g.lmod);
  f.i32(0);
  f.get(n);
  f.get(g.lmask);
  f.op(I32_AND);
  f.op(SELECT2);
  f.set(mod);
  f.get(out);
  f.get(lower);
  f.op(I32_LT_U, IF2, VOID2);
  f.get(out);
  f.get(mod);
  f.op(I32_ADD);
  f.set(out);
  f.op(END2);
  f.get(out);
  f.get(lower);
  f.get(g.lm);
  f.op(I32_ADD);
  f.op(I32_GT_U, IF2, VOID2);
  f.get(out);
  f.get(mod);
  f.op(I32_SUB);
  f.set(out);
  f.op(END2);
  f.get(out);
  f.i32(16777215);
  f.op(I32_AND);
  f.set(out);
}
function effective(k, mmm, rrr, ea, newR, ext) {
  const f = k.f;
  if (mmm === 6) {
    if (ext === void 0) return false;
    if (rrr === 4) return "imm";
    if (rrr !== 0 || !constantInMemory(k, ext)) return false;
    f.i32(ext);
    f.set(ea);
    return "abs";
  }
  if (!k.aguOf(rrr)) return false;
  f.get(k.r[rrr]);
  f.set(newR);
  switch (mmm) {
    case 0:
      f.get(k.r[rrr]);
      f.set(ea);
      aguUpdate(k, rrr, false, k.n[rrr], newR);
      break;
    case 1:
      f.get(k.r[rrr]);
      f.set(ea);
      aguUpdate(k, rrr, true, k.n[rrr], newR);
      break;
    case 2:
      f.get(k.r[rrr]);
      f.set(ea);
      aguUpdate(k, rrr, false, null, newR);
      break;
    case 3:
      f.get(k.r[rrr]);
      f.set(ea);
      aguUpdate(k, rrr, true, null, newR);
      break;
    case 4:
      f.get(k.r[rrr]);
      f.set(ea);
      break;
    case 5:
      aguUpdate(k, rrr, true, k.n[rrr], ea);
      break;
    case 7:
      aguUpdate(k, rrr, false, null, newR);
      f.get(newR);
      f.set(ea);
      break;
    default:
      return false;
  }
  return true;
}
function constantInMemory(k, ea) {
  return ea < k.d.bridged ? ea < k.d.sizeXY : ea < k.d.sizeP;
}
function inMemory(k, ea) {
  const f = k.f, d = k.d;
  if (d.sizeXY === d.sizeP) {
    f.get(ea);
    f.i32(d.sizeP);
    f.op(I32_LT_U);
    return;
  }
  f.get(ea);
  f.i32(d.bridged);
  f.op(I32_LT_U);
  f.op(IF2, I32);
  f.get(ea);
  f.i32(d.sizeXY);
  f.op(I32_LT_U);
  f.op(ELSE2);
  f.get(ea);
  f.i32(d.sizeP);
  f.op(I32_LT_U);
  f.op(END2);
}
function address(k, ea, area) {
  const f = k.f, d = k.d;
  f.i32(area === "x" ? d.memX : d.memY);
  f.i32(d.memP);
  f.get(ea);
  f.i32(d.bridged);
  f.op(I32_LT_U);
  f.op(SELECT2);
  f.get(ea);
  f.i32(2);
  f.op(I32_SHL);
  f.op(I32_ADD);
}
function readMem(k, ea, area, out) {
  address(k, ea, area);
  k.f.mem(LOAD32, 0);
  k.f.set(out);
}
function writeMem(k, ea, area, value, selfModified) {
  const f = k.f;
  const at = k.tmp32(), v = k.tmp32();
  address(k, ea, area);
  f.set(at);
  f.get(value);
  f.i32(16777215);
  f.op(I32_AND);
  f.set(v);
  f.get(at);
  f.mem(LOAD32, 0);
  f.get(v);
  f.op(I32_NE);
  f.get(k.wrote);
  f.op(I32_OR);
  f.set(k.wrote);
  k.wroteAny = true;
  f.get(at);
  f.get(v);
  f.mem(STORE32, 0);
  if (k.d.bridged <= k.start + k.words) {
    k.writesMemory = true;
    f.get(ea);
    f.i32(Math.max(k.start, k.d.bridged));
    f.op(I32_GE_U);
    f.get(ea);
    f.i32(k.start + k.words);
    f.op(I32_LT_U);
    f.op(I32_AND);
    f.get(selfModified);
    f.op(I32_OR);
    f.set(selfModified);
  }
}
function setFlag(k, bit) {
  k.f.get(k.sr);
  k.f.i32(bit);
  k.f.op(I32_OR);
  k.f.set(k.sr);
}
function putFlag(k, bit) {
  const f = k.f, c = k.tmp32();
  f.set(c);
  f.get(k.sr);
  f.i32(~bit);
  f.op(I32_AND);
  f.get(c);
  f.i32(Math.log2(bit));
  f.op(I32_SHL);
  f.op(I32_OR);
  f.set(k.sr);
}
function limited(k, acc, out) {
  const f = k.f, t = k.tmp64(), up = k.s1 ? 1n : 0n;
  f.get(acc);
  f.i64(8n + up);
  f.op(I64_SHL);
  f.i64(8n);
  f.op(I64_SHR_S);
  f.set(t);
  f.get(t);
  f.i64(-140737488355328n);
  f.op(I64_LT_S, IF2, VOID2);
  setFlag(k, L);
  f.i32(8388608);
  f.set(out);
  f.op(ELSE2);
  f.get(t);
  f.i64(140737471578112n);
  f.op(I64_GT_S, IF2, VOID2);
  setFlag(k, L);
  f.i32(8388607);
  f.set(out);
  f.op(ELSE2);
  f.get(acc);
  f.i64(24n - up);
  f.op(I64_SHR_U);
  f.op(I32_WRAP);
  f.i32(16777215);
  f.op(I32_AND);
  f.set(out);
  f.op(END2, END2);
}
function wordToAcc(k, value) {
  const f = k.f;
  f.get(value);
  f.i32(8);
  f.op(I32_SHL);
  f.i32(8);
  f.op(I32_SHR_S);
  f.op(I64_EXTEND_S);
  f.i64(24n);
  f.op(I64_SHL);
  f.i64(MASK56);
  f.op(I64_AND);
}
var ACC_A = 14;
var ACC_B = 15;
function readReg(k, id2, out) {
  const f = k.f;
  switch (id2) {
    case 4:
      f.get(k.x0);
      break;
    case 5:
      f.get(k.x1);
      break;
    case 6:
      f.get(k.y0);
      break;
    case 7:
      f.get(k.y1);
      break;
    case 8:
    case 9:
      f.get(id2 === 8 ? k.a : k.b);
      f.op(I32_WRAP);
      f.i32(16777215);
      f.op(I32_AND);
      break;
    case 10:
    case 11:
      f.get(id2 === 10 ? k.a : k.b);
      f.i64(48n);
      f.op(I64_SHR_U);
      f.op(I32_WRAP);
      f.i32(24);
      f.op(I32_SHL);
      f.i32(24);
      f.op(I32_SHR_S);
      f.i32(16777215);
      f.op(I32_AND);
      break;
    case 12:
    case 13:
      f.get(id2 === 12 ? k.a : k.b);
      f.i64(24n);
      f.op(I64_SHR_U);
      f.op(I32_WRAP);
      f.i32(16777215);
      f.op(I32_AND);
      break;
    case ACC_A:
    case ACC_B:
      limited(k, id2 === ACC_A ? k.a : k.b, out);
      return true;
    default:
      if ((id2 & 24) === 16) f.get(k.r[id2 & 7]);
      else if ((id2 & 24) === 24) f.get(k.n[id2 & 7]);
      else return false;
  }
  f.set(out);
  return true;
}
function writeReg(k, id2, value) {
  const f = k.f;
  const acc = (which, keep, shift, mask) => {
    k.writes[which === k.a ? "a" : "b"] = true;
    f.get(which);
    f.i64(keep);
    f.op(I64_AND);
    f.get(value);
    f.i32(mask);
    f.op(I32_AND);
    f.op(I64_EXTEND_U);
    f.i64(shift);
    f.op(I64_SHL);
    f.op(I64_OR);
    f.set(which);
  };
  switch (id2) {
    case 4:
      f.get(value);
      f.set(k.x0);
      k.writes.x = true;
      return true;
    case 5:
      f.get(value);
      f.set(k.x1);
      k.writes.x = true;
      return true;
    case 6:
      f.get(value);
      f.set(k.y0);
      k.writes.y = true;
      return true;
    case 7:
      f.get(value);
      f.set(k.y1);
      k.writes.y = true;
      return true;
    case 8:
    case 9:
      acc(id2 === 8 ? k.a : k.b, 0xffffffff000000n, 0n, 16777215);
      return true;
    case 10:
    case 11:
      acc(id2 === 10 ? k.a : k.b, 0x00ffffffffffffn, 48n, 255);
      return true;
    case 12:
    case 13:
      acc(id2 === 12 ? k.a : k.b, 0xff000000ffffffn, 24n, 16777215);
      return true;
    case ACC_A:
    case ACC_B: {
      const which = id2 === ACC_A ? k.a : k.b;
      k.writes[id2 === ACC_A ? "a" : "b"] = true;
      wordToAcc(k, value);
      f.set(which);
      return true;
    }
    default:
      if ((id2 & 24) === 16) {
        f.get(value);
        f.set(k.r[id2 & 7]);
        k.writes.r.add(id2 & 7);
        return true;
      }
      if ((id2 & 24) === 24) {
        f.get(value);
        f.set(k.n[id2 & 7]);
        k.writes.n.add(id2 & 7);
        return true;
      }
      return false;
  }
}
var EE = [4, 5, ACC_A, ACC_B];
var FF = [6, 7, ACC_A, ACC_B];
function jjj(k, code, d) {
  const f = k.f;
  if (code < 2) {
    f.get(d ? k.a : k.b);
    return;
  }
  if (code < 4) {
    const [hi, lo] = code === 2 ? [k.x1, k.x0] : [k.y1, k.y0];
    f.get(hi);
    f.op(I64_EXTEND_U);
    f.i64(24n);
    f.op(I64_SHL);
    f.get(lo);
    f.op(I64_EXTEND_U);
    f.op(I64_OR);
    f.i64(16n);
    f.op(I64_SHL);
    f.i64(16n);
    f.op(I64_SHR_S);
    f.i64(MASK56);
    f.op(I64_AND);
    return;
  }
  wordToAcc(k, [k.x0, k.y0, k.x1, k.y1][code - 4]);
}
function zero(k, value) {
  k.f.get(value);
  k.f.op(I64_EQZ);
  putFlag(k, Z);
}
function markDirty(k, mask, value, d) {
  const f = k.f;
  k.writes.ccr = true;
  f.get(k.dirty);
  f.i32(mask);
  f.op(I32_OR);
  f.set(k.dirty);
  f.get(value);
  f.set(k.alu);
  f.i32(d);
  f.set(k.ab);
}
function overflow(k, unlimited, result) {
  const f = k.f;
  f.get(unlimited);
  f.i64(48n);
  f.op(I64_SHR_S);
  f.get(result);
  f.i64(48n);
  f.op(I64_SHR_S);
  f.op(I64_XOR);
  f.i64(255n);
  f.op(I64_AND);
  f.i64(0n);
  f.op(I64_NE);
  putFlag(k, V);
}
function limitByV(k) {
  const f = k.f;
  f.get(k.sr);
  f.i32(V);
  f.op(I32_AND);
  f.op(IF2, VOID2);
  setFlag(k, L);
  f.op(END2);
}
function flushCcr(k) {
  const f = k.f, m2 = k.tmp32(), mask = k.s1 ? 511 : 1022, msb = k.s1 ? 46n : 47n;
  f.get(k.dirty);
  f.op(IF2, VOID2);
  f.i32(0);
  f.set(k.dirty);
  k.writes.ccr = true;
  f.get(k.alu);
  f.i64(46n);
  f.op(I64_SHR_U);
  f.op(I32_WRAP);
  f.i32(mask);
  f.op(I32_AND);
  f.set(m2);
  f.get(m2);
  f.i32(mask);
  f.op(I32_NE);
  f.get(m2);
  f.i32(0);
  f.op(I32_NE);
  f.op(I32_AND);
  putFlag(k, E);
  f.get(k.alu);
  f.i64(msb);
  f.op(I64_SHR_U);
  f.get(k.alu);
  f.i64(msb - 1n);
  f.op(I64_SHR_U);
  f.op(I64_XOR);
  f.i64(1n);
  f.op(I64_AND);
  f.op(I64_EQZ);
  putFlag(k, U);
  f.get(k.alu);
  f.i64(55n);
  f.op(I64_SHR_U);
  f.op(I32_WRAP);
  f.i32(1);
  f.op(I32_AND);
  putFlag(k, N);
  f.op(END2);
}
function aluOp(k, code, op) {
  const f = k.f, byte = op & 255, d = byte >> 3 & 1, acc = d ? k.b : k.a;
  const out = k.tmp64();
  switch (code) {
    case 0:
      return null;
    case 1: {
      const [s1, s2] = [[k.x0, k.x0], [k.y0, k.y0], [k.x1, k.x0], [k.y1, k.y0], [k.x0, k.y1], [k.y0, k.x0], [k.x1, k.y0], [k.y1, k.x1]][byte >> 4 & 7];
      const res = k.tmp64();
      for (const s of [s1, s2]) {
        f.get(s);
        f.i32(8);
        f.op(I32_SHL);
        f.i32(8);
        f.op(I32_SHR_S);
        f.op(I64_EXTEND_S);
      }
      f.op(I64_MUL);
      f.i64(1n);
      f.op(I64_SHL);
      if (byte & 4) {
        f.set(res);
        f.i64(0n);
        f.get(res);
        f.op(I64_SUB);
      }
      if (byte & 2) {
        f.get(acc);
        f.i64(8n);
        f.op(I64_SHL);
        f.i64(8n);
        f.op(I64_SHR_S);
        f.op(I64_ADD);
      }
      f.set(res);
      f.get(res);
      f.i64(MASK56);
      f.op(I64_AND);
      f.set(out);
      zero(k, out);
      overflow(k, res, out);
      limitByV(k);
      markDirty(k, E | U | N, out, d);
      if (byte & 1) {
        const rounder = k.s1 ? 0x400000n : 0x800000n, mask = (rounder << 1n) - 1n;
        f.get(out);
        f.i64(rounder);
        f.op(I64_ADD);
        f.set(res);
        f.get(res);
        f.i64(mask);
        f.op(I64_AND);
        f.op(I64_EQZ, IF2, VOID2);
        f.get(res);
        f.i64(~(rounder << 1n));
        f.op(I64_AND);
        f.set(res);
        f.op(END2);
        f.get(res);
        f.i64(~mask);
        f.op(I64_AND);
        f.set(res);
        f.get(res);
        f.i64(MASK56);
        f.op(I64_AND);
        f.set(out);
        zero(k, out);
        overflow(k, res, out);
        limitByV(k);
        markDirty(k, E | U | N, out, d);
      }
      return { d, value: out };
    }
    case 2:
    case 3:
    case 5:
      return addSubCmp(k, code, d, () => jjj(k, byte >> 4 & 7, d));
    // ADD, SUB, CMP
    case 4:
      jjj(k, byte >> 4 & 7, d);
      f.set(out);
      return { d, value: out };
    // TFR
    case 6: {
      flushCcr(k);
      zero(k, acc);
      f.i32(0);
      putFlag(k, V);
      markDirty(k, E | U | N, acc, d);
      return null;
    }
    case 7:
    case 8: {
      const t = k.tmp64();
      f.get(acc);
      f.i64(8n);
      f.op(I64_SHL);
      f.i64(8n);
      f.op(I64_SHR_S);
      f.set(t);
      if (code === 7) {
        f.i64(0n);
        f.get(t);
        f.op(I64_SUB);
      } else {
        f.i64(0n);
        f.get(t);
        f.op(I64_SUB);
        f.get(t);
        f.get(t);
        f.i64(0n);
        f.op(I64_LT_S);
        f.op(SELECT2);
      }
      f.i64(MASK56);
      f.op(I64_AND);
      f.set(out);
      zero(k, out);
      if (code === 7) limitByV(k);
      markDirty(k, S | E | U | N, out, d);
      return { d, value: out };
    }
    case 10:
    case 11:
      return shiftOp(k, code === 10, d, d, 1);
    // ASL D, ASR D
    case 12:
    case 13: {
      const d1 = k.tmp32(), res = k.tmp32();
      f.get(acc);
      f.i64(24n);
      f.op(I64_SHR_U);
      f.op(I32_WRAP);
      f.i32(16777215);
      f.op(I32_AND);
      f.set(d1);
      f.get(d1);
      f.i32(code === 12 ? 23 : 0);
      f.op(I32_SHR_U);
      f.i32(1);
      f.op(I32_AND);
      putFlag(k, C);
      if (code === 12) {
        f.get(d1);
        f.i32(1);
        f.op(I32_SHL);
        f.i32(16777215);
        f.op(I32_AND);
      } else {
        f.get(d1);
        f.i32(1);
        f.op(I32_SHR_U);
      }
      f.set(res);
      f.get(acc);
      f.i64(0xff000000ffffffn);
      f.op(I64_AND);
      f.get(res);
      f.op(I64_EXTEND_U);
      f.i64(24n);
      f.op(I64_SHL);
      f.op(I64_OR);
      f.set(out);
      f.get(res);
      f.i32(23);
      f.op(I32_SHR_U);
      putFlag(k, N);
      f.get(res);
      f.op(I32_EQZ);
      putFlag(k, Z);
      f.i32(0);
      putFlag(k, V);
      return { d, value: out };
    }
    case 9: {
      f.i64(0n);
      f.set(out);
      f.get(k.sr);
      f.i32(~(E | N | V));
      f.op(I32_AND);
      f.i32(U | Z);
      f.op(I32_OR);
      f.set(k.sr);
      return { d, value: out };
    }
  }
  return false;
}
function addSubCmp(k, code, d, operand) {
  const f = k.f, acc = d ? k.b : k.a, res = k.tmp64(), out = k.tmp64();
  f.get(acc);
  operand();
  f.op(code === 2 ? I64_ADD : I64_SUB);
  f.set(res);
  f.get(res);
  f.i64(MASK56);
  f.op(I64_AND);
  f.set(out);
  if (code === 2) {
    zero(k, out);
    f.get(res);
    f.i64(MASK56);
    f.op(I64_GT_U);
    putFlag(k, C);
    f.i32(0);
    putFlag(k, V);
  } else {
    f.get(res);
    f.i64(MASK56);
    f.op(I64_GT_U);
    putFlag(k, C);
    f.i32(0);
    putFlag(k, V);
    zero(k, out);
  }
  markDirty(k, E | U | N, out, d);
  return code === 5 ? null : { d, value: out };
}
function immediateAlu(k, kind, op, ext) {
  const code = kind < 24 ? 2 : kind < 26 ? 3 : 5, long = kind & 1, d = op >> 3 & 1;
  if (long && ext === void 0) return false;
  const iiiiii = BigInt(op >> 8 & 63);
  const value = long ? BigInt.asUintN(56, BigInt(ext << 8 >> 8) << 24n) : iiiiii << 24n;
  const r = addSubCmp(k, code, d, () => k.f.i64(value));
  if (r) {
    k.f.get(r.value);
    k.f.set(r.d ? k.b : k.a);
    k.writes[r.d ? "b" : "a"] = true;
  }
  return true;
}
function displacementMove(k, kind, op, ext, exit, selfModified) {
  const f = k.f, long = kind >= 20, area = kind & 1 ? "y" : "x", rrr = op >> 8 & 7;
  const disp = long ? ext === void 0 ? NaN : ext << 8 >> 8 : ((op >> 11 & 63) << 1 | op >> 6 & 1) << 25 >> 25;
  const toMemory = long ? !(op >> 6 & 1) : !(op >> 4 & 1), id2 = long ? op & 63 : op & 15;
  if (Number.isNaN(disp) || id2 < 4 || id2 >= 32 || !k.aguOf(rrr)) return false;
  const step = k.tmp32(), ea = k.tmp32(), v = k.tmp32();
  f.i32(Math.abs(disp));
  f.set(step);
  aguUpdate(k, rrr, disp > 0, step, ea);
  inMemory(k, ea);
  f.op(I32_EQZ, IF2, VOID2);
  exit();
  f.op(END2);
  if (toMemory) {
    if (!readReg(k, id2, v)) return false;
    writeMem(k, ea, area, v, selfModified);
  } else {
    readMem(k, ea, area, v);
    if (!writeReg(k, id2, v)) return false;
  }
  return true;
}
function shiftOp(k, left2, dst, src, sh) {
  const f = k.f, t = k.tmp64(), out = k.tmp64(), shift = BigInt(sh);
  if (left2 && sh > 55) return null;
  f.get(src ? k.b : k.a);
  f.i64(8n);
  f.op(I64_SHL);
  f.i64(8n);
  f.op(I64_SHR_S);
  f.set(t);
  if (!sh) f.i32(0);
  else {
    f.get(t);
    f.i64(left2 ? 56n - shift : shift - 1n);
    f.op(I64_SHR_U);
    f.i64(1n);
    f.op(I64_AND);
    f.op(I32_WRAP);
  }
  putFlag(k, C);
  f.get(t);
  f.i64(shift);
  f.op(left2 ? I64_SHL : I64_SHR_S);
  f.i64(MASK56);
  f.op(I64_AND);
  f.set(out);
  zero(k, out);
  if (left2) {
    const mask = BigInt.asUintN(64, -(1n << 63n) >> shift) >> 8n, v = k.tmp64();
    f.get(t);
    f.i64(BigInt.asIntN(64, mask));
    f.op(I64_AND);
    f.set(v);
    f.get(v);
    f.i64(BigInt.asIntN(64, mask));
    f.op(I64_NE);
    f.get(v);
    f.i64(0n);
    f.op(I64_NE);
    f.op(I32_AND);
    putFlag(k, V);
    limitByV(k);
  } else {
    f.i32(0);
    putFlag(k, V);
  }
  markDirty(k, E | U | N, out, dst);
  return { d: dst, value: out };
}
function moveOp(k, code, op, ext, exit, selfModified, alu) {
  const f = k.f;
  const checkAll = (eas) => {
    for (const ea of eas) {
      inMemory(k, ea);
      f.op(I32_EQZ, IF2, VOID2);
      exit();
      f.op(END2);
    }
    return alu();
  };
  const commit = (rrr, newR, how) => {
    if (how === true) {
      f.get(newR);
      f.set(k.r[rrr]);
      k.writes.r.add(rrr);
    }
  };
  const single = (mmm, rrr, write, body, area, reg) => {
    const ea = k.tmp32(), nR = k.tmp32(), v = k.tmp32();
    const how = effective(k, mmm, rrr, ea, nR, ext);
    if (!how) return false;
    if (how === "imm") {
      if (!write || !alu()) return false;
      f.i32(ext);
      f.set(v);
      return body(null, v) && writeReg(k, reg, v);
    }
    if (!checkAll([ea])) return false;
    commit(rrr, nR, how);
    if (!body(ea, v)) return false;
    if (write) {
      readMem(k, ea, area, v);
      return writeReg(k, reg, v);
    }
    if (!readReg(k, reg, v)) return false;
    writeMem(k, ea, area, v, selfModified);
    return true;
  };
  switch (code) {
    case 0:
      return alu();
    case 1: {
      const writeX = op >> 15 & 1, writeY = op >> 22 & 1, ee = op >> 18 & 3, ff = op >> 16 & 3;
      const MM = op >> 11 & 3, RRR = op >> 8 & 7, mm = op >> 20 & 3, rr = (op >> 13 & 3) + (RRR >= 4 ? 0 : 4);
      const ry = rr & 7, eaX = k.tmp32(), eaY = k.tmp32(), nX = k.tmp32(), nY = k.tmp32();
      if (!effective(k, [4, 1, 2, 3][MM], RRR, eaX, nX) || !effective(k, [4, 1, 2, 3][mm], ry, eaY, nY)) return false;
      if (!checkAll([eaX, eaY])) return false;
      commit(RRR, nX, true);
      commit(ry, nY, true);
      const vx = k.tmp32(), vy = k.tmp32();
      if (!writeX) {
        if (!readReg(k, EE[ee], vx)) return false;
        writeMem(k, eaX, "x", vx, selfModified);
      }
      if (!writeY) {
        if (!readReg(k, FF[ff], vy)) return false;
        writeMem(k, eaY, "y", vy, selfModified);
      }
      if (writeX) {
        readMem(k, eaX, "x", vx);
        writeReg(k, EE[ee], vx);
      }
      if (writeY) {
        readMem(k, eaY, "y", vy);
        writeReg(k, FF[ff], vy);
      }
      return true;
    }
    case 2:
    case 3:
      return single(
        op >> 11 & 7,
        op >> 8 & 7,
        (op >> 15 & 1) === 1,
        () => true,
        code === 2 ? "x" : "y",
        (op >> 20 & 3) << 3 | op >> 16 & 7
      );
    case 9:
    case 10: {
      const ea = k.tmp32(), v = k.tmp32(), write = op >> 15 & 1, id2 = (op >> 20 & 3) << 3 | op >> 16 & 7;
      const area = code === 9 ? "x" : "y";
      if (!constantInMemory(k, op >> 8 & 63) || !alu()) return false;
      f.i32(op >> 8 & 63);
      f.set(ea);
      if (write) {
        readMem(k, ea, area, v);
        return writeReg(k, id2, v);
      }
      if (!readReg(k, id2, v)) return false;
      writeMem(k, ea, area, v, selfModified);
      return true;
    }
    case 4:
    case 5: {
      const d = code === 4 ? op >> 17 & 1 : op >> 19 & 1, s2 = k.tmp32();
      const reg = code === 4 ? EE[op >> 18 & 3] : FF[op >> 16 & 3], area = code === 4 ? "x" : "y";
      return single(op >> 11 & 7, op >> 8 & 7, (op >> 15 & 1) === 1, () => {
        limited(k, d ? k.b : k.a, s2);
        if (code === 4) {
          f.get(s2);
          f.set(op >> 16 & 1 ? k.y1 : k.y0);
          k.writes.y = true;
        } else {
          f.get(s2);
          f.set(op >> 18 & 1 ? k.x1 : k.x0);
          k.writes.x = true;
        }
        return true;
      }, area, reg);
    }
    case 6: {
      const v = k.tmp32();
      return alu() && readReg(k, op >> 13 & 31, v) && writeReg(k, op >> 8 & 31, v);
    }
    case 7: {
      const id2 = op >> 16 & 31, imm = op >> 8 & 255, v = k.tmp32();
      if (!alu()) return false;
      if (id2 >= 4 && id2 <= 7) {
        f.i32(imm << 16);
        f.set(v);
        return writeReg(k, id2, v);
      }
      if (id2 === ACC_A || id2 === ACC_B) {
        k.writes[id2 === ACC_A ? "a" : "b"] = true;
        f.i64(BigInt(imm << 24 >> 24) << 40n & MASK56);
        f.set(id2 === ACC_A ? k.a : k.b);
        return true;
      }
      if ((id2 & 16) === 16) {
        f.i32(imm);
        f.set(v);
        return writeReg(k, id2, v);
      }
      return false;
    }
    case 11: {
      const ea = k.tmp32(), nR = k.tmp32(), rrr = op >> 8 & 7;
      if (!effective(k, op >> 11 & 3, rrr, ea, nR) || !alu()) return false;
      commit(rrr, nR, true);
      return true;
    }
    case 8: {
      const lll = (op >> 19 & 1) << 2 | op >> 16 & 3, write = op >> 15 & 1, rrr = op >> 8 & 7;
      const ea = k.tmp32(), nR = k.tmp32(), vx = k.tmp32(), vy = k.tmp32();
      const how = effective(k, op >> 11 & 7, rrr, ea, nR, ext);
      if (!how || how === "imm" || !checkAll([ea])) return false;
      commit(rrr, nR, how);
      const pairs = [[12, 8], [13, 9], [5, 4], [7, 6]];
      if (!write) {
        if (lll < 4) {
          readReg(k, pairs[lll][0], vx);
          readReg(k, pairs[lll][1], vy);
        } else if (lll < 6) {
          const acc = lll === 4 ? k.a : k.b;
          f.get(acc);
          f.i64(24n);
          f.op(I64_SHR_U);
          f.op(I32_WRAP);
          f.i32(16777215);
          f.op(I32_AND);
          f.set(vx);
          f.get(acc);
          f.op(I32_WRAP);
          f.i32(16777215);
          f.op(I32_AND);
          f.set(vy);
        } else {
          limited(k, lll === 6 ? k.a : k.b, vx);
          limited(k, lll === 6 ? k.b : k.a, vy);
        }
        writeMem(k, ea, "x", vx, selfModified);
        writeMem(k, ea, "y", vy, selfModified);
        return true;
      }
      readMem(k, ea, "x", vx);
      readMem(k, ea, "y", vy);
      if (lll < 4) return writeReg(k, pairs[lll][0], vx) && writeReg(k, pairs[lll][1], vy);
      if (lll < 6) {
        const acc = lll === 4 ? k.a : k.b;
        k.writes[lll === 4 ? "a" : "b"] = true;
        f.get(vx);
        f.op(I64_EXTEND_U);
        f.i64(24n);
        f.op(I64_SHL);
        f.get(vy);
        f.op(I64_EXTEND_U);
        f.op(I64_OR);
        f.i64(16n);
        f.op(I64_SHL);
        f.i64(16n);
        f.op(I64_SHR_S);
        f.i64(MASK56);
        f.op(I64_AND);
        f.set(acc);
        return true;
      }
      return writeReg(k, lll === 6 ? ACC_A : ACC_B, vx) && writeReg(k, lll === 6 ? ACC_B : ACC_A, vy);
    }
  }
  return false;
}
function condition(k, cccc) {
  const f = k.f;
  flushCcr(k);
  const bit = (mask) => {
    f.get(k.sr);
    f.i32(Math.log2(mask));
    f.op(I32_SHR_U);
    f.i32(1);
    f.op(I32_AND);
  };
  const nv = () => {
    bit(N);
    bit(V);
    f.op(I32_NE);
  };
  const not = () => f.op(I32_EQZ);
  switch (cccc) {
    case 0:
      bit(C);
      not();
      break;
    case 8:
      bit(C);
      break;
    case 5:
      bit(E);
      not();
      break;
    case 13:
      bit(E);
      break;
    case 2:
      bit(Z);
      not();
      break;
    case 10:
      bit(Z);
      break;
    case 6:
      bit(L);
      not();
      break;
    case 14:
      bit(L);
      break;
    case 3:
      bit(N);
      not();
      break;
    case 11:
      bit(N);
      break;
    case 1:
      nv();
      not();
      break;
    case 9:
      nv();
      break;
    // NR/NN: (Z + (!U & !E)) == 1 / == 0
    case 12:
    case 4:
      bit(Z);
      bit(U);
      not();
      bit(E);
      not();
      f.op(I32_AND);
      f.op(I32_ADD);
      f.i32(cccc === 12 ? 1 : 0);
      f.op(I32_EQ);
      break;
    // GT/LE: (Z + (N != V)) == 0 / == 1
    case 7:
    case 15:
      bit(Z);
      nv();
      f.op(I32_ADD);
      f.i32(cccc === 7 ? 0 : 1);
      f.op(I32_EQ);
      break;
  }
}
function jumpOp(k, kind, op, ext, at, words) {
  const f = k.f, next = at + words;
  let target, cccc = -1;
  switch (kind) {
    case 1:
      cccc = op >> 12 & 15;
      target = op & 4095;
      break;
    // Jcc xxx
    case 2:
      target = op & 4095;
      break;
    // JMP xxx
    case 3:
    case 4:
    case 13: {
      const mmmrrr = op >> 8 & 63;
      if (kind === 3) cccc = op & 15;
      if (mmmrrr >> 3 === 4) return jumpTo(k, kind === 13, cccc, () => f.get(k.r[mmmrrr & 7]), next);
      if (mmmrrr !== 48 || ext === void 0) return false;
      target = ext;
      break;
    }
    case 12:
      target = op & 4095;
      break;
    // JSR xxx
    case 14:
      cccc = op >> 12 & 15;
      target = op & 4095;
      break;
    // JScc xxx
    case 15: {
      const v = k.tmp64();
      stackSlot(k);
      f.mem(LOAD64, 0);
      f.set(v);
      f.get(v);
      f.i64(24n);
      f.op(I64_SHR_U);
      f.op(I32_WRAP);
      f.i32(16777215);
      f.op(I32_AND);
      f.set(k.pcOut);
      f.get(k.sp);
      f.i32(1);
      f.op(I32_SUB);
      f.set(k.sp);
      f.get(k.sc);
      f.i32(1);
      f.op(I32_SUB);
      f.i32(255);
      f.op(I32_AND);
      f.set(k.sc);
      k.writes.stack = true;
      return true;
    }
    case 5:
    case 6: {
      const disp = (op >> 6 & 15) << 5 | op & 31, offset = disp << 23 >> 23;
      if (kind === 5) {
        cccc = op >> 12 & 15;
        if (offset < 0 && k.backedgeHook < 0) return false;
      }
      target = at + offset;
      break;
    }
    case 7:
    case 8:
      if (ext === void 0) return false;
      if (kind === 7) cccc = op & 15;
      target = at + (ext << 8 >> 8);
      break;
    default:
      return false;
  }
  if (target < 0 || target >= k.d.sizeP) return false;
  const t = target;
  return jumpTo(k, kind >= 12, cccc, () => f.i32(t), next);
}
function stackSlot(k) {
  const f = k.f;
  f.get(k.sp);
  f.i32(15);
  f.op(I32_AND);
  f.i32(3);
  f.op(I32_SHL);
  f.i32(k.d.ss);
  f.op(I32_ADD);
}
function jumpTo(k, jsr, cccc, target, next) {
  const f = k.f;
  if (cccc >= 0) {
    condition(k, cccc);
    f.op(IF2, VOID2);
  }
  if (jsr) {
    const slot = k.tmp32();
    k.writes.stack = true;
    f.get(k.sp);
    f.i32(1);
    f.op(I32_ADD);
    f.set(k.sp);
    f.get(k.sc);
    f.i32(1);
    f.op(I32_ADD);
    f.i32(255);
    f.op(I32_AND);
    f.set(k.sc);
    stackSlot(k);
    f.set(slot);
    flushCcr(k);
    const v = k.tmp64();
    f.i64(BigInt(next & 16777215) << 24n);
    f.get(k.sr);
    f.op(I64_EXTEND_U);
    f.op(I64_OR);
    f.set(v);
    f.get(slot);
    f.mem(LOAD64, 0);
    f.get(v);
    f.op(I64_NE);
    f.get(k.wrote);
    f.op(I32_OR);
    f.set(k.wrote);
    k.wroteAny = true;
    f.get(slot);
    f.get(v);
    f.mem(STORE64, 0);
  }
  target();
  f.set(k.pcOut);
  if (cccc >= 0) {
    f.op(ELSE2);
    f.i32(next);
    f.set(k.pcOut);
    f.op(END2);
  }
  return true;
}
function transferOp(k, kind, op) {
  const f = k.f, d = op >> 3 & 1;
  condition(k, op >> 12 & 15);
  f.op(IF2, VOID2);
  if (kind !== 11) {
    const v = k.tmp64();
    jjj(k, op >> 4 & 7, d);
    f.set(v);
    f.get(v);
    f.set(d ? k.b : k.a);
    k.writes[d ? "b" : "a"] = true;
  }
  if (kind !== 9) {
    f.get(k.r[op >> 8 & 7]);
    f.set(k.r[op & 7]);
    k.writes.r.add(op & 7);
  }
  f.op(END2);
}
function scan(view, d, pc, classify, maxWords, volatile, first) {
  const list = [];
  const end = maxWords ? pc + maxWords : d.sizeP;
  const word = (at) => first && at === pc ? first.op : first && at === pc + 1 && first.ext !== void 0 ? first.ext : view.getUint32(d.memP + 4 * at, true);
  for (let at = pc; at + 2 < d.sizeP && list.length < 48; ) {
    if (at !== pc && volatile.has(at)) break;
    const op = word(at);
    const kind = classify(op);
    if (kind === 65535) break;
    const jump = kind >> 16 ? kind & 255 : 0, move = jump ? 0 : kind >> 8, alu = jump ? 0 : kind & 255;
    const mmm6 = (op >> 11 & 7) === 6;
    const long = jump ? EXTENDED.has(jump) || [3, 4, 13].includes(jump) && mmm6 : [2, 3, 4, 5, 8].includes(move) && mmm6;
    const words = long ? 2 : 1;
    if (at + words > end) break;
    list.push({ op, ext: long ? word(at + 1) : void 0, words, move, alu, jump });
    at += words;
    if (isJump(jump) || at === end) break;
  }
  return list;
}
function readDesc(view, at) {
  const w = (i) => view.getUint32(at + 4 * i, true);
  return {
    x: w(0),
    y: w(1),
    a: w(2),
    b: w(3),
    r: w(4),
    n: w(5),
    m: w(6),
    mMask: w(7),
    mModulo: w(8),
    sr: w(9),
    pc: w(10),
    ccrAb: w(11),
    ccrAlu: w(12),
    ccrDirty: w(13),
    memX: w(14),
    memY: w(15),
    memP: w(16),
    bridged: w(17),
    sizeXY: w(18),
    sizeP: w(19),
    modeMask: w(20),
    sp: w(21),
    sc: w(22),
    ss: w(23),
    la: w(24),
    lc: w(25),
    lf: w(26),
    stale: w(28),
    wrote: w(29),
    dsp: w(30)
  };
}
function staticTarget(i, at) {
  const { jump, op, ext } = i;
  switch (jump) {
    case 1:
    case 2:
    case 12:
    case 14:
      return op & 4095;
    case 3:
    case 4:
    case 13:
      return (op >> 8 & 63) === 48 && ext !== void 0 ? ext : null;
    case 5:
    case 6:
      return at + (((op >> 6 & 15) << 5 | op & 31) << 23 >> 23);
    case 7:
    case 8:
      return ext === void 0 ? null : at + (ext << 8 >> 8);
  }
  return null;
}
var Refused = class {
  constructor(block2, index) {
    this.block = block2;
    this.index = index;
  }
  block;
  index;
};
function discover(view, d, entry, classify, loop, covered, links, volatile) {
  const blocks = /* @__PURE__ */ new Map(), work = [entry];
  while (work.length && blocks.size < 24) {
    const s = work.shift();
    if (s !== entry && covered.has(s)) {
      links.add(s);
      continue;
    }
    if (s < 0 || s + 2 >= d.sizeP) continue;
    (volatile.get(s) ?? [void 0]).forEach((variant, k) => {
      const key = variant ? `${s}/${k}` : `${s}`;
      if (blocks.has(key)) return;
      const list = scan(view, d, s, classify, loop && loop.la1 > s ? loop.la1 - s : 0, volatile, variant);
      if (!list.length) return;
      const words = list.reduce((n, i) => n + i.words, 0), next = s + words, last = list[list.length - 1];
      blocks.set(key, { start: s, list, words, next, variant });
      const jump = isJump(last.jump) ? last.jump : 0;
      if (!jump) {
        work.push(loop && next === loop.la1 ? loop.start : next);
        return;
      }
      const target = staticTarget(last, next - last.words);
      if (target !== null) work.push(target);
      if ([1, 3, 5, 7, 12, 13, 14].includes(jump)) work.push(next);
    });
  }
  return [...blocks.values()];
}
function lowerInstruction(k, i, exitBefore, selfModified) {
  const f = k.f, { op, ext, move, alu } = i;
  if ((move === 12 || move === 13) && !alu) return true;
  if (move === 12 || move === 13) {
    condition(k, op >> 8 & 15);
    f.op(IF2, VOID2);
    const backup = k.tmp32();
    if (move === 12) {
      f.get(k.sr);
      f.i32(255);
      f.op(I32_AND);
      f.set(backup);
    }
    const r2 = aluOp(k, alu, op);
    if (r2 === false) return false;
    if (r2) {
      f.get(r2.value);
      f.set(r2.d ? k.b : k.a);
      k.writes[r2.d ? "b" : "a"] = true;
    }
    if (move === 12) {
      f.get(k.sr);
      f.i32(16776960);
      f.op(I32_AND);
      f.get(backup);
      f.op(I32_OR);
      f.set(k.sr);
      f.i32(0);
      f.set(k.dirty);
      k.writes.ccr = true;
    }
    f.op(END2);
    return true;
  }
  if (move === 0) {
    const r2 = aluOp(k, alu, op);
    if (r2 === false) return false;
    if (r2) {
      f.get(r2.value);
      f.set(r2.d ? k.b : k.a);
      k.writes[r2.d ? "b" : "a"] = true;
    }
    return true;
  }
  const preA = k.tmp64(), preB = k.tmp64();
  let r = null;
  const ok = moveOp(k, move, op, ext, exitBefore, selfModified, () => {
    if (alu) {
      f.get(k.a);
      f.set(preA);
      f.get(k.b);
      f.set(preB);
    }
    r = aluOp(k, alu, op);
    return r !== false;
  });
  if (!ok || r === false) return false;
  const res = r;
  if (res) {
    const acc = res.d ? k.b : k.a, pre = res.d ? preB : preA;
    k.writes[res.d ? "b" : "a"] = true;
    f.get(res.value);
    f.get(pre);
    f.op(I64_NE, IF2, VOID2);
    f.get(res.value);
    f.set(acc);
    f.op(END2);
  }
  return true;
}
function lowerRegion(view, d, blocks, links, id2, backedge) {
  const lo = Math.min(...blocks.map((b) => b.start)), hi = Math.max(...blocks.map((b) => b.next));
  const k = new Block(d, view, lo, hi - lo), f = k.f, n = blocks.length, BUDGET = 0;
  if (backedge) k.backedgeHook = links.length;
  const selfModified = f.local(I32), la1 = f.local(I32), stop = f.local(I32), verified = f.local(I32);
  f.op(BLOCK, VOID2, BLOCK, VOID2, LOOP, VOID2);
  for (let i = 0; i < n; i++) f.op(BLOCK, VOID2);
  for (let i = 0; i < n; i++) {
    const { start: start2, variant } = blocks[i];
    f.get(k.pcOut);
    f.i32(start2);
    f.op(I32_EQ);
    if (variant) {
      f.i32(0);
      f.mem(LOAD32, d.memP + 4 * start2);
      f.i32(variant.op);
      f.op(I32_EQ, I32_AND);
      if (variant.ext !== void 0) {
        f.i32(0);
        f.mem(LOAD32, d.memP + 4 * start2 + 4);
        f.i32(variant.ext);
        f.op(I32_EQ, I32_AND);
      }
    }
    f.op(BR_IF, i);
  }
  f.op(BR, n + 2);
  const addDone = (count) => {
    if (count) {
      f.get(k.done);
      f.i32(count);
      f.op(I32_ADD);
      f.set(k.done);
    }
  };
  for (let b = 0; b < n; b++) {
    f.op(END2);
    const { start: start2, list, next } = blocks[b], toExit = n - b + 1, toChanged = n - b, toDispatch = n - 1 - b;
    k.resetTemps();
    let at = start2;
    const once = b < 32;
    if (once) {
      f.get(verified);
      f.i32(1 << b);
      f.op(I32_AND, I32_EQZ, IF2, VOID2);
    }
    const words = list.flatMap((i) => i.ext === void 0 ? [i.op] : [i.op, i.ext]);
    for (let w = 0; w < words.length; w += 2) {
      f.i32(0);
      if (w + 1 < words.length) {
        f.mem(LOAD64, d.memP + 4 * at);
        f.i64(BigInt(words[w]) | BigInt(words[w + 1]) << 32n);
        f.op(I64_NE);
        at += 2;
      } else {
        f.mem(LOAD32, d.memP + 4 * at);
        f.i32(words[w]);
        f.op(I32_NE);
        at++;
      }
      f.op(BR_IF, toChanged + (once ? 1 : 0));
    }
    if (once) {
      f.get(verified);
      f.i32(1 << b);
      f.op(I32_OR);
      f.set(verified);
      f.op(END2);
    }
    f.get(BUDGET);
    f.get(k.done);
    f.op(I32_SUB);
    f.set(stop);
    f.get(stop);
    f.i32(1);
    f.op(I32_LT_S, BR_IF, toExit);
    if (next - start2 > 1) {
      f.get(la1);
      f.i32(start2);
      f.op(I32_GT_U);
      f.get(la1);
      f.i32(next);
      f.op(I32_LT_U);
      f.op(I32_AND, BR_IF, toExit);
    }
    at = start2;
    let jumped = false;
    for (let j = 0; j < list.length; j++) {
      const i = list[j], here = at;
      at += i.words;
      k.resetTemps();
      k.writesMemory = false;
      const exitBefore = () => {
        addDone(j);
        f.i32(here);
        f.set(k.pcOut);
        f.op(BR, toExit + 1);
      };
      if (j) {
        f.get(stop);
        f.i32(j);
        f.op(I32_LE_S, IF2, VOID2);
        exitBefore();
        f.op(END2);
      }
      if (i.jump >= 9 && i.jump <= 11) {
        transferOp(k, i.jump, i.op);
        continue;
      }
      if (i.jump >= 18 && i.jump <= 27) {
        if (!(i.jump < 22 ? displacementMove(k, i.jump, i.op, i.ext, exitBefore, selfModified) : immediateAlu(k, i.jump, i.op, i.ext)))
          throw new Refused(b, j);
        if (k.writesMemory) {
          f.get(selfModified);
          f.op(IF2, VOID2);
          addDone(j + 1);
          f.i32(at);
          f.set(k.pcOut);
          f.op(BR, toExit + 1);
          f.op(END2);
        }
        continue;
      }
      if (i.jump === 16 || i.jump === 17) {
        const r = shiftOp(k, i.jump === 16, i.op & 1, i.op >> 7 & 1, i.op >> 1 & 63);
        if (!r) throw new Refused(b, j);
        f.get(r.value);
        f.set(r.d ? k.b : k.a);
        k.writes[r.d ? "b" : "a"] = true;
        continue;
      }
      if (i.jump === 5 && i.op >> 9 & 1 && k.backedgeHook >= 0 && j === list.length - 1) {
        k.backedges.push(f.bytes.length);
        f.i32(d.dsp);
        f.get(k.done);
        f.i32(j);
        f.op(I32_ADD);
        f.i32(here);
        f.op(CALL);
        unsigned32(f.bytes, k.backedgeHook);
        f.get(k.done);
        f.op(I32_ADD);
        f.set(k.done);
      }
      if (i.jump) {
        if (j !== list.length - 1 || !jumpOp(k, i.jump, i.op, i.ext, here, i.words)) throw new Refused(b, j);
        jumped = true;
        continue;
      }
      if (!lowerInstruction(k, i, exitBefore, selfModified)) throw new Refused(b, j);
      if (k.writesMemory) {
        f.get(selfModified);
        f.op(IF2, VOID2);
        addDone(j + 1);
        f.i32(at);
        f.set(k.pcOut);
        f.op(BR, toExit + 1);
        f.op(END2);
      }
    }
    if (!jumped) {
      f.i32(next);
      f.set(k.pcOut);
    }
    addDone(list.length);
    {
      f.get(k.pcOut);
      f.get(la1);
      f.op(I32_EQ, IF2, VOID2);
      f.get(k.lc);
      f.i32(1);
      f.op(I32_LE_S, BR_IF, toExit + 1);
      f.get(k.lc);
      f.i32(1);
      f.op(I32_SUB);
      f.set(k.lc);
      k.writes.lc = true;
      stackSlot(k);
      f.mem(LOAD64, 0);
      f.i64(24n);
      f.op(I64_SHR_U);
      f.op(I32_WRAP);
      f.i32(16777215);
      f.op(I32_AND);
      f.set(k.pcOut);
      f.op(END2);
    }
    f.op(BR, toDispatch);
  }
  f.op(END2, END2);
  f.i32(1);
  f.set(k.codeChanged);
  f.op(END2);
  for (const at of [...k.backedges].reverse()) {
    const stores = new Fn(2);
    storeRegisters(stores, k, d);
    f.bytes.splice(at, 0, ...stores.bytes);
  }
  return assembleRegion(k, d, la1, links, id2);
}
function storeRegisters(out, k, d) {
  const R = k.regs, r = k.r, n = k.n;
  const pairOut = (hi, lo, at) => {
    out.i32(0);
    out.get(hi);
    out.op(I64_EXTEND_U);
    out.i64(24n);
    out.op(I64_SHL);
    out.get(lo);
    out.op(I64_EXTEND_U);
    out.op(I64_OR);
    out.mem(STORE64, at);
  };
  if (k.writes.x) pairOut(R.x1, R.x0, d.x);
  if (k.writes.y) pairOut(R.y1, R.y0, d.y);
  if (k.writes.a) out.store(STORE64, d.a, R.a);
  if (k.writes.b) out.store(STORE64, d.b, R.b);
  if (k.used.has("sr")) out.store(STORE32, d.sr, R.sr);
  if (k.writes.ccr) {
    out.store(STORE64, d.ccrAlu, R.alu);
    out.store(STORE8, d.ccrAb, R.ab);
    out.store(STORE32, d.ccrDirty, R.dirty);
  }
  if (k.writes.stack) {
    out.store(STORE32, d.sp, R.sp);
    out.store(STORE8, d.sc, R.sc);
  }
  if (k.writes.lc) out.store(STORE32, d.lc, R.lc);
  for (const i of k.writes.r) out.store(STORE32, d.r + 4 * i, r[i]);
  for (const i of k.writes.n) out.store(STORE32, d.n + 4 * i, n[i]);
  if (k.wroteAny) {
    out.get(k.wrote);
    out.op(IF2, VOID2);
    out.i32(0);
    out.i32(1);
    out.mem(STORE8, d.wrote);
    out.i32(0);
    out.set(k.wrote);
    out.op(END2);
  }
}
function assembleRegion(k, d, la1, links, id2) {
  const out = new Fn(2), regs = k, u = k.used, R = regs.regs;
  out.types.push(...k.f.types);
  const x = out.local(I64);
  const fail = () => {
    out.get(1);
    out.i32(-1);
    out.get(1);
    out.op(SELECT2, RETURN, END2);
  };
  out.i32(0);
  out.mem(LOAD8U, d.stale + id2);
  out.op(IF2, VOID2);
  fail();
  out.i32(0);
  out.mem(LOAD32, d.sr);
  out.i32(d.modeMask);
  out.op(I32_AND);
  out.i32(k.s1 ? SR_S1 : 0);
  out.op(I32_NE, IF2, VOID2);
  fail();
  out.i32(0);
  out.mem(LOAD32, d.la);
  out.i32(1);
  out.op(I32_ADD);
  out.i32(-1);
  out.i32(0);
  out.mem(LOAD32, d.sr);
  out.i32(d.lf);
  out.op(I32_AND);
  out.op(SELECT2);
  out.set(la1);
  for (const [i, g] of k.agu) {
    const m = d.m + 4 * i;
    if (g.mode === "wrap") {
      out.i32(0);
      out.mem(LOAD32, m);
      out.i32(g.m);
      out.op(I32_NE, IF2, VOID2);
      fail();
      continue;
    }
    out.i32(0);
    out.mem(LOAD32, m);
    out.i32(65535);
    out.op(I32_AND);
    if (g.mode === "linear") {
      out.i32(65535);
      out.op(I32_NE, IF2, VOID2);
      fail();
      continue;
    }
    out.i32(1);
    out.op(I32_SUB);
    out.i32(32767);
    out.op(I32_GE_U, IF2, VOID2);
    fail();
    out.load(LOAD32, m, g.lm);
    out.load(LOAD32, d.mMask + 4 * i, g.lmask);
    out.load(LOAD32, d.mModulo + 4 * i, g.lmod);
  }
  const pairIn = (at, lo, hi) => {
    out.i32(0);
    out.mem(LOAD64, at);
    out.set(x);
    out.get(x);
    out.op(I32_WRAP);
    out.i32(16777215);
    out.op(I32_AND);
    out.set(lo);
    out.get(x);
    out.i64(24n);
    out.op(I64_SHR_U);
    out.op(I32_WRAP);
    out.i32(16777215);
    out.op(I32_AND);
    out.set(hi);
  };
  if (u.has("x")) pairIn(d.x, R.x0, R.x1);
  if (u.has("y")) pairIn(d.y, R.y0, R.y1);
  if (u.has("a")) out.load(LOAD64, d.a, R.a);
  if (u.has("b")) out.load(LOAD64, d.b, R.b);
  if (u.has("sr")) out.load(LOAD32, d.sr, R.sr);
  if (u.has("ccr")) {
    out.load(LOAD64, d.ccrAlu, R.alu);
    out.load(LOAD8U, d.ccrAb, R.ab);
    out.load(LOAD32, d.ccrDirty, R.dirty);
  }
  if (u.has("stack")) {
    out.load(LOAD32, d.sp, R.sp);
    out.load(LOAD8U, d.sc, R.sc);
  }
  if (u.has("lc")) out.load(LOAD32, d.lc, R.lc);
  const r = k.r, n = k.n;
  for (let i = 0; i < 8; i++) {
    if (u.has("r" + i)) out.load(LOAD32, d.r + 4 * i, r[i]);
    if (u.has("n" + i)) out.load(LOAD32, d.n + 4 * i, n[i]);
  }
  out.load(LOAD32, d.pc, k.pcOut);
  out.get(1);
  out.set(k.done);
  out.insertAt = out.bytes.length;
  out.inserted = k.f.bytes;
  storeRegisters(out, k, d);
  out.store(STORE32, d.pc, k.pcOut);
  links.forEach((target, i) => {
    out.get(k.pcOut);
    out.i32(target);
    out.op(I32_EQ);
    out.get(k.pcOut);
    out.get(la1);
    out.op(I32_NE, I32_AND, IF2, VOID2);
    out.get(0);
    out.get(k.done);
    out.bytes.push(RETURN_CALL);
    unsigned32(out.bytes, i);
    out.op(END2);
  });
  out.i32(-2);
  out.get(k.done);
  out.get(k.codeChanged);
  out.get(k.done);
  out.op(I32_EQZ, I32_AND, SELECT2);
  return out;
}
function compileRegion(memory, descAt, pc, classify, covered = /* @__PURE__ */ new Set(), volatile = /* @__PURE__ */ new Map(), id2 = 0, backedge = false) {
  const found = /* @__PURE__ */ new Set();
  const view = new DataView(memory.buffer), d = readDesc(view, descAt);
  const sr = view.getUint32(d.sr, true);
  const loop = sr & d.lf ? {
    la1: view.getUint32(d.la, true) + 1,
    start: Number(view.getBigUint64(d.ss + 8 * (view.getUint32(d.sp, true) & 15), true) >> 24n & 0xffffffn)
  } : null;
  let blocks = discover(view, d, pc, classify, loop, covered, found, volatile);
  const links = [...found];
  for (let attempt = 0; attempt < 32 && blocks.length && blocks[0].start === pc; attempt++) {
    try {
      const fn = lowerRegion(view, d, blocks, links, id2, backedge);
      const code = [];
      for (const b of blocks) {
        let at = b.start;
        for (const i of b.list) {
          if (!(b.variant && at === b.start)) code.push([at, { op: i.op, ext: i.ext }]);
          at += i.words;
        }
      }
      return { fn, starts: blocks.map((b) => b.start), links, code };
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      const b = blocks[error.block];
      if (error.index === 0) {
        blocks = blocks.filter((_, i) => i !== error.block);
        continue;
      }
      b.list = b.list.slice(0, error.index);
      b.words = b.list.reduce((n, i) => n + i.words, 0);
      b.next = b.start + b.words;
    }
  }
  return null;
}
var tailCalls = WebAssembly.validate(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 3, 2, 1, 0, 10, 6, 1, 4, 0, 18, 0, 11));
var sameVariant = (a, b) => a.op === b.op && a.ext === b.ext;
function createDspJit({ realtime = false } = {}) {
  const stats = { compiled: 0, reused: 0, refused: 0, generatedBytes: 0, compileMs: 0, patched: 0, retired: 0, deferred: 0 };
  let budget = 8, refilled = 0;
  const byEntry = /* @__PURE__ */ new Map(), regions = /* @__PURE__ */ new WeakMap();
  const seen = /* @__PURE__ */ new Map(), volatile = /* @__PURE__ */ new Map(), live = /* @__PURE__ */ new Set();
  let nextId = 1;
  const drop = (entry) => {
    for (const start2 of entry.starts) if (byEntry.get(start2) === entry) byEntry.delete(start2);
    live.delete(entry);
  };
  const retire = (view, stale, entry) => {
    view.setUint8(stale + entry.id, 1);
    stats.retired++;
    drop(entry);
  };
  function compileAt(memory, desc, pc, classify, backedge) {
    const t = performance.now(), view = new DataView(memory.buffer), stale = view.getUint32(desc + 4 * 28, true);
    const id2 = nextId;
    nextId = nextId % 65535 + 1;
    view.setUint8(stale + id2, 0);
    const compile2 = () => compileRegion(memory, desc, pc, classify, tailCalls ? byEntry : /* @__PURE__ */ new Set(), volatile, id2, !!backedge);
    let region = compile2();
    if (!region) {
      stats.refused++;
      return null;
    }
    const changed = region.code.filter(([at, v]) => {
      const was = seen.get(at);
      return was !== void 0 && !sameVariant(was, v);
    });
    if (changed.length && changed.length <= 4) {
      for (const [at, v] of changed) {
        let versions = volatile.get(at);
        if (!versions) {
          volatile.set(at, versions = [seen.get(at)]);
          stats.patched++;
        }
        if (versions.length < 4 && !versions.some((w) => sameVariant(w, v))) versions.push(v);
        for (const holder of [...live].filter((r) => r.code.includes(at))) {
          retire(view, stale, holder);
          for (const linker of holder.linkers) retire(view, stale, linker);
        }
      }
      region = compile2();
      if (!region) {
        stats.refused++;
        return null;
      }
    }
    for (const [at, v] of region.code) seen.set(at, v);
    const bytes = moduleBytes(region.fn, memory.buffer instanceof SharedArrayBuffer, region.links.length, !!backedge);
    const imports = { m: memory };
    if (backedge) imports.b = backedge;
    region.links.forEach((target, i) => {
      imports["f" + i] = byEntry.get(target).run;
    });
    const instance = new WebAssembly.Instance(new WebAssembly.Module(bytes), { e: imports });
    const entry = { run: instance.exports.run, starts: region.starts, id: id2, code: region.code.map(([at]) => at), linkers: /* @__PURE__ */ new Set() };
    regions.set(entry.run, entry);
    for (const target of region.links) byEntry.get(target).linkers.add(entry);
    for (const start2 of entry.starts) if (!byEntry.has(start2)) byEntry.set(start2, entry);
    live.add(entry);
    stats.compiled++;
    stats.generatedBytes += bytes.length;
    stats.compileMs += performance.now() - t;
    return entry.run;
  }
  return {
    stats,
    options: {
      defussDspCompile(memory, desc, pc, classify, backedge) {
        const hit = byEntry.get(pc);
        if (hit) {
          stats.reused++;
          return hit.run;
        }
        if (realtime) {
          const now = performance.now();
          budget = Math.min(8, budget + (now - refilled) / 4);
          refilled = now;
          if (budget < 0) {
            stats.deferred++;
            return false;
          }
        }
        const t = performance.now();
        try {
          return compileAt(memory, desc, pc, classify, backedge);
        } finally {
          if (realtime) budget -= performance.now() - t;
        }
      },
      /** A holder dropped the region (changed code or modes): later compiles at its block starts start fresh. */
      defussDspRelease(run) {
        const entry = regions.get(run);
        if (entry) drop(entry);
      }
    }
  };
}

// src/rate.ts
var TAPS = 96;
var PHASES = 512;
var delay = (TAPS - 1) / 2;
var tableCache = /* @__PURE__ */ new Map();
function coefficients(inputRate, outputRate) {
  const key = `${inputRate}/${outputRate}`;
  const saved = tableCache.get(key);
  if (saved) return saved;
  const table = new Float32Array(TAPS * PHASES);
  const cutoff = 0.94 * Math.min(1, outputRate / inputRate);
  for (let p = 0; p < PHASES; p++) {
    let sum = 0;
    for (let k = 0; k < TAPS; k++) {
      const x = k - delay + p / PHASES;
      const window = 0.42 - 0.5 * Math.cos(2 * Math.PI * k / (TAPS - 1)) + 0.08 * Math.cos(4 * Math.PI * k / (TAPS - 1));
      const weight = window * (x === 0 ? cutoff : Math.sin(Math.PI * cutoff * x) / (Math.PI * x));
      table[p * TAPS + k] = weight;
      sum += weight;
    }
    for (let k = 0; k < TAPS; k++) table[p * TAPS + k] /= sum;
  }
  if (tableCache.size >= 8) tableCache.delete(tableCache.keys().next().value);
  tableCache.set(key, table);
  return table;
}
var RateConverter = class {
  constructor(inputRate, outputRate) {
    this.inputRate = inputRate;
    this.outputRate = outputRate;
    if (![inputRate, outputRate].every((x) => Number.isSafeInteger(x) && x >= 8e3 && x <= 192e3)) throw new RangeError("Unsupported PCM rate");
    this.table = inputRate === outputRate ? new Float32Array(0) : coefficients(inputRate, outputRate);
    this.groupDelaySeconds = inputRate === outputRate ? 0 : delay / inputRate;
  }
  inputRate;
  outputRate;
  phase = 0;
  cursor = 0;
  table;
  // Double mapping keeps the convolution inner loop contiguous at the ring boundary.
  l = new Float32Array(TAPS * 2);
  r = new Float32Array(TAPS * 2);
  groupDelaySeconds;
  render(left2, right2, offset, count, pull) {
    while (count > 0) {
      const n = Math.min(count, 512, Math.max(1, Math.floor(2048 * this.outputRate / this.inputRate)));
      if (this.inputRate === this.outputRate) {
        const pcm = pull(n);
        for (let i = 0; i < n; i++) {
          left2[offset + i] = pcm[2 * i];
          right2[offset + i] = pcm[2 * i + 1];
        }
      } else {
        const needed = Math.floor((this.phase + n * this.inputRate) / this.outputRate);
        const pcm = needed ? pull(needed) : null;
        const table = this.table, hl = this.l, hr = this.r, inputRate = this.inputRate, outputRate = this.outputRate;
        let at = 0, phase = this.phase, cursor = this.cursor;
        for (let i = 0; i < n; i++) {
          phase += inputRate;
          while (phase >= outputRate) {
            phase -= outputRate;
            if (--cursor < 0) cursor = TAPS - 1;
            hl[cursor] = hl[cursor + TAPS] = pcm[at++];
            hr[cursor] = hr[cursor + TAPS] = pcm[at++];
          }
          const base = TAPS * Math.floor(phase * PHASES / outputRate);
          let l = 0, r = 0;
          for (let k = 0; k < TAPS; k += 16) {
            const t = base + k, h = cursor + k;
            let w = table[t];
            l += w * hl[h];
            r += w * hr[h];
            w = table[t + 1];
            l += w * hl[h + 1];
            r += w * hr[h + 1];
            w = table[t + 2];
            l += w * hl[h + 2];
            r += w * hr[h + 2];
            w = table[t + 3];
            l += w * hl[h + 3];
            r += w * hr[h + 3];
            w = table[t + 4];
            l += w * hl[h + 4];
            r += w * hr[h + 4];
            w = table[t + 5];
            l += w * hl[h + 5];
            r += w * hr[h + 5];
            w = table[t + 6];
            l += w * hl[h + 6];
            r += w * hr[h + 6];
            w = table[t + 7];
            l += w * hl[h + 7];
            r += w * hr[h + 7];
            w = table[t + 8];
            l += w * hl[h + 8];
            r += w * hr[h + 8];
            w = table[t + 9];
            l += w * hl[h + 9];
            r += w * hr[h + 9];
            w = table[t + 10];
            l += w * hl[h + 10];
            r += w * hr[h + 10];
            w = table[t + 11];
            l += w * hl[h + 11];
            r += w * hr[h + 11];
            w = table[t + 12];
            l += w * hl[h + 12];
            r += w * hr[h + 12];
            w = table[t + 13];
            l += w * hl[h + 13];
            r += w * hr[h + 13];
            w = table[t + 14];
            l += w * hl[h + 14];
            r += w * hr[h + 14];
            w = table[t + 15];
            l += w * hl[h + 15];
            r += w * hr[h + 15];
          }
          left2[offset + i] = l;
          right2[offset + i] = r;
        }
        this.phase = phase;
        this.cursor = cursor;
      }
      offset += n;
      count -= n;
    }
  }
};

// src/device.ts
var devices = {
  jp8000: { id: 4, name: "je8086", hash: "d2c7f2ccf457553c5c05b2095a187f700e481c67a4bbde1ef793f5241f7d3061" },
  "virus-b": { id: 0, name: "osirus", hash: "7cced72a1465feca71163117934082386da5799eedd48150be2fa6e00962242f" }
};
async function readWasm(url) {
  if (url.protocol === "file:" && typeof process !== "undefined" && process.versions.node) {
    const fs = await import("node:fs/promises");
    return fs.readFile(url);
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not load engine (${res.status})`);
  return new Uint8Array(await res.arrayBuffer());
}
var FREE_JP8000_SHA256 = "b24e3e3c7e38c814ce9a2114e2f5564233fe838e6963791b5a8b9697ad3b7a26";
var FIRMWARE = {
  [devices.jp8000.hash]: { model: "jp8000", variant: "Original vendor JL8000 v1.05" },
  [devices["virus-b"].hash]: { model: "virus-b", variant: "Access Virus B" },
  [FREE_JP8000_SHA256]: { model: "jp8000", variant: "OSS JL8000 free" }
};
async function describeFirmware(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength !== 524288) throw new Error("Expected a 512 KiB JL8000 or Virus B flash image");
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)));
  const sha256 = Array.from(hash, (n) => n.toString(16).padStart(2, "0")).join("");
  return { ...FIRMWARE[sha256], sha256 };
}
async function openDevice(model, firmware, outputRate, assets, mode = "jit", realtime = false, allowUnverified = false) {
  if (model === "nord2x") throw new Error("Nord Lead 2X has no qualified JIT backend in this release");
  if (mode !== "jit" && mode !== "interpreter" && !(model === "jp8000" && mode === "desktop-jit")) throw new RangeError("Unsupported execution mode");
  if (!Number.isSafeInteger(outputRate) || outputRate < 8e3 || outputRate > 192e3) throw new RangeError("Unsupported output rate");
  const owned = new Uint8Array(firmware);
  const known = await describeFirmware(owned);
  if (!known.model && !allowUnverified) throw new Error(`Unrecognized firmware revision (${known.sha256.slice(0, 12)}). See the supported firmware table, or set allowUnverifiedFirmware for a rebuilt image.`);
  if (known.model && known.model !== model) throw new Error("Firmware belongs to a different instrument");
  const def = devices[model];
  const [factory, wasmBinary] = await Promise.all([
    import(new URL(`${def.name}_engine.mjs`, assets).href),
    readWasm(new URL(`${def.name}_engine.wasm`, assets))
  ]);
  const esp = model === "jp8000" && mode !== "interpreter" ? createEspJit(mode === "desktop-jit" ? "desktop" : "cycle") : void 0;
  const dsp = model === "virus-b" && mode === "jit" ? createDspJit({ realtime }) : void 0;
  const mod = await factory.default({ wasmBinary, noInitialRun: true, print() {
  }, printErr() {
  }, ...esp?.options, ...dsp?.options });
  if (model === "virus-b") {
    if (mode === "jit" && !mod._va_virus_jit_mode) throw new Error("Virus engine lacks its JIT entry point");
    mod._va_virus_jit_mode?.(mode === "jit" ? 1 : 0);
  }
  const handle = mod._gmr_create(def.id, outputRate);
  if (!handle) throw new Error("Device allocation failed");
  const pointers = [];
  function alloc(size) {
    const ptr = mod._malloc(size);
    if (!ptr) throw new Error("Wasm allocation failed");
    pointers.push(ptr);
    return ptr;
  }
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    for (const ptr of pointers) mod._free(ptr);
    mod._gmr_destroy(handle);
  }
  try {
    let pull2 = function(count) {
      const code2 = mod._gmr_process(handle, 0, pcmAt, count, midiAt, pending, outAt, outCapacity, outSizeAt);
      if (code2 !== 0) throw new Error(`Device render failed (${code2})`);
      const sent = new DataView(mod.HEAPU8.buffer).getUint32(outSizeAt, true);
      if (sent) {
        outChunks.push(mod.HEAPU8.slice(outAt, outAt + sent));
        outBytes += sent;
        while (outBytes > 1024 * 1024) {
          const old = outChunks.shift();
          outBytes -= old.length;
          outDropped += old.length;
        }
      }
      pending = 0;
      nativeFrames += count;
      if (!outView || outView.buffer !== mod.HEAPF32.buffer) outView = new Float32Array(mod.HEAPF32.buffer, pcmAt, 4096);
      return outView;
    };
    var pull = pull2;
    const rom = alloc(owned.length);
    mod.HEAPU8.set(owned, rom);
    const code = mod._gmr_load_rom(handle, rom, owned.length);
    mod._free(rom);
    pointers.pop();
    if (code !== 0 || !mod._gmr_is_valid(handle)) throw new Error(`Device boot failed (${code})`);
    const nativeRate = mod._gmr_get_samplerate(handle);
    const rate = new RateConverter(nativeRate, outputRate);
    const midiCapacity = 1024 * 1024;
    const midiAt = alloc(midiCapacity), pcmAt = alloc(2048 * 2 * 4);
    const outCapacity = 64 * 1024, outAt = alloc(outCapacity), outSizeAt = alloc(4);
    const outChunks = [];
    let outBytes = 0, outDropped = 0;
    let pending = 0, nativeFrames = 0, outView;
    return {
      midi(packet2) {
        if (closed) throw new Error("Device closed");
        if (packet2.byteLength > midiCapacity - pending) throw new RangeError("Native MIDI queue full");
        mod.HEAPU8.set(packet2, midiAt + pending);
        pending += packet2.byteLength;
      },
      takeMidiOut() {
        if (outChunks.length === 1) {
          outBytes = 0;
          return outChunks.pop();
        }
        const bytes = new Uint8Array(outBytes);
        let at = 0;
        for (const chunk of outChunks) {
          bytes.set(chunk, at);
          at += chunk.length;
        }
        outChunks.length = 0;
        outBytes = 0;
        return bytes;
      },
      render(left2, right2, offset, count) {
        if (closed) throw new Error("Device closed");
        if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(count) || offset < 0 || count < 0 || offset + count > Math.min(left2.length, right2.length)) throw new RangeError("Invalid stereo render range");
        rate.render(left2, right2, offset, count, pull2);
      },
      stats() {
        const e = esp?.stats;
        return {
          nativeRate,
          nativeFrames,
          outputRate,
          midiOutDroppedBytes: outDropped,
          srcDelaySeconds: rate.groupDelaySeconds,
          desktopTiming: mode === "desktop-jit" ? 1 : 0,
          jitEnabled: mode === "interpreter" ? 0 : 1,
          jitCacheHits: e?.cacheHits ?? 0,
          jitModules: e?.compiled ?? mod._va_virus_jit_stat?.(0) ?? 0,
          jitCompiledFrames: e?.compiledFrames ?? 0,
          jitFallbackFrames: e?.interpretedFrames ?? 0,
          jitCompiledInstructions: mod._va_virus_jit_stat?.(1) ?? 0,
          jitMultiplyInstructions: mod._va_virus_jit_stat?.(4) ?? 0,
          jitIdleInstructions: mod._va_virus_jit_stat?.(3) ?? 0,
          jitInterpreterInstructions: mod._va_virus_jit_stat?.(2) ?? 0,
          jitUnsupported: e?.unsupported ?? 0,
          jitBytes: e?.generatedBytes ?? mod._va_virus_jit_stat?.(5) ?? 0,
          jitCompileMs: e?.compileMs ?? mod._va_virus_jit_stat?.(6) ?? 0,
          // VERIFIED: jitRegion* count the DSP56300 region compiler (src/jit/dsp563.ts); the counters above keep the per-instruction translator's.
          jitRegions: dsp?.stats.compiled ?? 0,
          jitRegionInstructions: mod._va_virus_jit_stat?.(8) ?? 0,
          jitRegionBytes: dsp?.stats.generatedBytes ?? 0,
          jitRegionCompileMs: dsp?.stats.compileMs ?? 0
        };
      },
      close
    };
  } catch (error) {
    close();
    throw error;
  }
}

// node_modules/ringbuf.js/dist/index.mjs
var RingBuffer = class {
  /** Allocate the SharedArrayBuffer for a RingBuffer, based on the type and
   * capacity required
   * @param capacity The number of elements the ring buffer will be
   * able to hold.
   * @param type A typed array constructor, the type that this ring
   * buffer will hold.
   * @return A SharedArrayBuffer of the right size.
   */
  static getStorageForCapacity(capacity, type) {
    if (!type.BYTES_PER_ELEMENT) {
      throw TypeError("Pass in an ArrayBuffer subclass");
    }
    const bytes = 8 + (capacity + 1) * type.BYTES_PER_ELEMENT;
    return new SharedArrayBuffer(bytes);
  }
  /**
   * @param sab A SharedArrayBuffer obtained by calling
   * {@link RingBuffer.getStorageForCapacity}.
   * @param type A typed array constructor, the type that this ring
   * buffer will hold.
   */
  constructor(sab, type) {
    if (type.BYTES_PER_ELEMENT === void 0) {
      throw TypeError("Pass a concrete typed array class as second argument");
    }
    this._type = type;
    this._capacity = (sab.byteLength - 8) / type.BYTES_PER_ELEMENT;
    this.buf = sab;
    this.write_ptr = new Uint32Array(this.buf, 0, 1);
    this.read_ptr = new Uint32Array(this.buf, 4, 1);
    this.storage = new type(this.buf, 8, this._capacity);
  }
  /**
   * @return the type of the underlying ArrayBuffer for this RingBuffer. This
   * allows implementing crude type checking.
   */
  type() {
    return this._type.name;
  }
  /**
   * Push elements to the ring buffer.
   * @param elements A typed array of the same type as passed in the ctor, to be written to the queue.
   * @param length If passed, the maximum number of elements to push.
   * If not passed, all elements in the input array are pushed.
   * @param offset If passed, a starting index in elements from which
   * the elements are read. If not passed, elements are read from index 0.
   * @return the number of elements written to the queue.
   */
  push(elements, length, offset = 0) {
    const rd = Atomics.load(this.read_ptr, 0);
    const wr = Atomics.load(this.write_ptr, 0);
    if ((wr + 1) % this._storage_capacity() === rd) {
      return 0;
    }
    const len = length !== void 0 ? length : elements.length;
    const to_write = Math.min(this._available_write(rd, wr), len);
    const first_part = Math.min(this._storage_capacity() - wr, to_write);
    const second_part = to_write - first_part;
    this._copy(elements, offset, this.storage, wr, first_part);
    this._copy(elements, offset + first_part, this.storage, 0, second_part);
    Atomics.store(
      this.write_ptr,
      0,
      (wr + to_write) % this._storage_capacity()
    );
    return to_write;
  }
  /**
   * Write bytes to the ring buffer using callbacks. This create wrapper
   * objects and can GC, so it's best to no use this variant from a real-time
   * thread such as an AudioWorklerProcessor `process` method.
   * The callback is passed two typed arrays of the same type, to be filled.
   * This allows skipping copies if the API that produces the data writes is
   * passed arrays to write to, such as `AudioData.copyTo`.
   * @param amount The maximum number of elements to write to the ring
   * buffer. If amount is more than the number of slots available for writing,
   * then the number of slots available for writing will be made available: no
   * overwriting of elements can happen.
   * @param cb A callback with two parameters, that are two typed
   * array of the correct type, in which the data need to be copied. If the
   * callback doesn't return anything, it is assumed all the elements
   * have been written to. Otherwise, it is assumed that the returned number is
   * the number of elements that have been written to, and those elements have
   * been written started at the beginning of the requested buffer space.
   *
   * @return The number of elements written to the queue.
   */
  writeCallback(amount, cb) {
    const rd = Atomics.load(this.read_ptr, 0);
    const wr = Atomics.load(this.write_ptr, 0);
    if ((wr + 1) % this._storage_capacity() === rd) {
      return 0;
    }
    const to_write = Math.min(this._available_write(rd, wr), amount);
    const first_part = Math.min(this._storage_capacity() - wr, to_write);
    const second_part = to_write - first_part;
    const first_part_buf = new this._type(
      this.storage.buffer,
      8 + wr * this.storage.BYTES_PER_ELEMENT,
      first_part
    );
    const second_part_buf = new this._type(
      this.storage.buffer,
      8 + 0,
      second_part
    );
    const written = cb(first_part_buf, second_part_buf) || to_write;
    Atomics.store(this.write_ptr, 0, (wr + written) % this._storage_capacity());
    return written;
  }
  /**
   * Write bytes to the ring buffer using a callback.
   *
   * This allows skipping copies if the API that produces the data writes is
   * passed arrays to write to, such as `AudioData.copyTo`.
   *
   * @param amount The maximum number of elements to write to the ring
   * buffer. If amount is more than the number of slots available for writing,
   * then the number of slots available for writing will be made available: no
   * overwriting of elements can happen.
   * @param cb A callback with five parameters:
   *
   * (1) The internal storage of the ring buffer as a typed array
   * (2) An offset to start writing from
   * (3) A number of elements to write at this offset
   * (4) Another offset to start writing from
   * (5) A number of elements to write at this second offset
   *
   * If the callback doesn't return anything, it is assumed all the elements
   * have been written to. Otherwise, it is assumed that the returned number is
   * the number of elements that have been written to, and those elements have
   * been written started at the beginning of the requested buffer space.
   * @return The number of elements written to the queue.
   */
  writeCallbackWithOffset(amount, cb) {
    const rd = Atomics.load(this.read_ptr, 0);
    const wr = Atomics.load(this.write_ptr, 0);
    if ((wr + 1) % this._storage_capacity() === rd) {
      return 0;
    }
    const to_write = Math.min(this._available_write(rd, wr), amount);
    const first_part = Math.min(this._storage_capacity() - wr, to_write);
    const second_part = to_write - first_part;
    const written = cb(this.storage, wr, first_part, 0, second_part) || to_write;
    Atomics.store(this.write_ptr, 0, (wr + written) % this._storage_capacity());
    return written;
  }
  /**
   * Read up to `elements.length` elements from the ring buffer. `elements` is a typed
   * array of the same type as passed in the ctor.
   * Returns the number of elements read from the queue, they are placed at the
   * beginning of the array passed as parameter.
   * @param elements An array in which the elements read from the
   * queue will be written, starting at the beginning of the array.
   * @param length If passed, the maximum number of elements to pop. If
   * not passed, up to elements.length are popped.
   * @param offset If passed, an index in elements in which the data is
   * written to. `elements.length - offset` must be greater or equal to
   * `length`.
   * @return The number of elements read from the queue.
   */
  pop(elements, length, offset = 0) {
    const rd = Atomics.load(this.read_ptr, 0);
    const wr = Atomics.load(this.write_ptr, 0);
    if (wr === rd) {
      return 0;
    }
    const len = length !== void 0 ? length : elements.length;
    const to_read = Math.min(this._available_read(rd, wr), len);
    const first_part = Math.min(this._storage_capacity() - rd, to_read);
    const second_part = to_read - first_part;
    this._copy(this.storage, rd, elements, offset, first_part);
    this._copy(this.storage, 0, elements, offset + first_part, second_part);
    Atomics.store(this.read_ptr, 0, (rd + to_read) % this._storage_capacity());
    return to_read;
  }
  /**
   * @return True if the ring buffer is empty false otherwise. This can be late
   * on the reader side: it can return true even if something has just been
   * pushed.
   */
  empty() {
    const rd = Atomics.load(this.read_ptr, 0);
    const wr = Atomics.load(this.write_ptr, 0);
    return wr === rd;
  }
  /**
   * @return True if the ring buffer is full, false otherwise. This can be late
   * on the write side: it can return true when something has just been popped.
   */
  full() {
    const rd = Atomics.load(this.read_ptr, 0);
    const wr = Atomics.load(this.write_ptr, 0);
    return (wr + 1) % this._storage_capacity() === rd;
  }
  /**
   * @return The usable capacity for the ring buffer: the number of elements
   * that can be stored.
   */
  capacity() {
    return this._capacity - 1;
  }
  /**
   * @return The number of elements available for reading. This can be late, and
   * report less elements that is actually in the queue, when something has just
   * been enqueued.
   */
  availableRead() {
    const rd = Atomics.load(this.read_ptr, 0);
    const wr = Atomics.load(this.write_ptr, 0);
    return this._available_read(rd, wr);
  }
  /**
   * Compatibility alias for availableRead().
   *
   * @return The number of elements available for reading. This can be late, and
   * report less elements that is actually in the queue, when something has just
   * been enqueued.
   *
   * @deprecated
   */
  available_read() {
    return this.availableRead();
  }
  /**
   * @return The number of elements available for writing. This can be late, and
   * report less elements that is actually available for writing, when something
   * has just been dequeued.
   */
  availableWrite() {
    const rd = Atomics.load(this.read_ptr, 0);
    const wr = Atomics.load(this.write_ptr, 0);
    return this._available_write(rd, wr);
  }
  /**
   * Compatibility alias for availableWrite.
   *
   * @return The number of elements available for writing. This can be late, and
   * report less elements that is actually available for writing, when something
   * has just been dequeued.
   *
   * @deprecated
   */
  available_write() {
    return this.availableWrite();
  }
  // private methods //
  /**
   * @return Number of elements available for reading, given a read and write
   * pointer.
   * @private
   */
  _available_read(rd, wr) {
    return (wr + this._storage_capacity() - rd) % this._storage_capacity();
  }
  /**
   * @return Number of elements available from writing, given a read and write
   * pointer.
   * @private
   */
  _available_write(rd, wr) {
    return this.capacity() - this._available_read(rd, wr);
  }
  /**
   * @return The size of the storage for elements not accounting the space for
   * the index, counting the empty slot.
   * @private
   */
  _storage_capacity() {
    return this._capacity;
  }
  /**
   * Copy `size` elements from `input`, starting at offset `offset_input`, to
   * `output`, starting at offset `offset_output`.
   * @param input The array to copy from
   * @param offset_input The index at which to start the copy
   * @param output The array to copy to
   * @param offset_output The index at which to start copying the elements to
   * @param size The number of elements to copy
   * @private
   */
  _copy(input, offset_input, output, offset_output, size) {
    if (!size) {
      return;
    }
    if (offset_input === 0 && offset_output + input.length <= this._storage_capacity() && input.length === size) {
      output.set(input, offset_output);
      return;
    }
    let i = 0;
    const unrollFactor = 16;
    for (; i <= size - unrollFactor; i += unrollFactor) {
      output[offset_output + i] = input[offset_input + i];
      output[offset_output + i + 1] = input[offset_input + i + 1];
      output[offset_output + i + 2] = input[offset_input + i + 2];
      output[offset_output + i + 3] = input[offset_input + i + 3];
      output[offset_output + i + 4] = input[offset_input + i + 4];
      output[offset_output + i + 5] = input[offset_input + i + 5];
      output[offset_output + i + 6] = input[offset_input + i + 6];
      output[offset_output + i + 7] = input[offset_input + i + 7];
      output[offset_output + i + 8] = input[offset_input + i + 8];
      output[offset_output + i + 9] = input[offset_input + i + 9];
      output[offset_output + i + 10] = input[offset_input + i + 10];
      output[offset_output + i + 11] = input[offset_input + i + 11];
      output[offset_output + i + 12] = input[offset_input + i + 12];
      output[offset_output + i + 13] = input[offset_input + i + 13];
      output[offset_output + i + 14] = input[offset_input + i + 14];
      output[offset_output + i + 15] = input[offset_input + i + 15];
    }
    for (; i < size; i++) {
      output[offset_output + i] = input[offset_input + i];
    }
  }
};

// src/transport/pipe.ts
var CHUNK = 128;
var CTRL = { active: 0, wake: 1, underruns: 2, missingFrames: 3, queue: 4, late: 5, rejected: 6, playSeq: 7, playLo: 8, playHi: 9, offsetLo: 14, offsetHi: 15, lowWater: 16 };
var BINS = 256;
var HEADER_BYTES = 68;
function timeBin(us) {
  if (us <= 2048) return Math.max(0, Math.ceil(us / 16) - 1);
  if (us <= 10240) return 127 + Math.ceil((us - 2048) / 128);
  return Math.min(BINS - 1, 191 + Math.ceil((us - 10240) / 1024));
}
function upperMicros(bin) {
  if (bin < 128) return (bin + 1) * 16;
  if (bin < 192) return 2048 + (bin - 127) * 128;
  return 10240 + (bin - 191) * 1024;
}
var AudioPipe = class {
  control;
  produced;
  ring;
  hist;
  maxMicros;
  lowWater = Infinity;
  lastPlayback = 0;
  lastContextOffset;
  scratch = new Float32Array(CHUNK * 2);
  constructor(storage) {
    this.ring = new RingBuffer(storage.audio, Float32Array);
    this.control = new Int32Array(storage.control, 0, 17);
    this.produced = new BigInt64Array(storage.control, 48, 1);
    this.maxMicros = new Int32Array(storage.control, 40, 2);
    this.hist = new Int32Array(storage.control, HEADER_BYTES, 2 * BINS);
  }
  get availableFrames() {
    return this.ring.availableRead() / 2;
  }
  get writableFrames() {
    return this.ring.availableWrite() / 2;
  }
  write(left2, right2, count) {
    if (!Number.isSafeInteger(count) || count < 0 || count > left2.length || count > right2.length || count > this.writableFrames) throw new RangeError("Invalid audio ring write");
    let offset = 0;
    while (offset < count) {
      const n = Math.min(count - offset, CHUNK);
      for (let i = 0; i < n; i++) {
        this.scratch[2 * i] = left2[offset + i];
        this.scratch[2 * i + 1] = right2[offset + i];
      }
      if (this.ring.push(this.scratch, n * 2) !== n * 2) throw new Error("Concurrent audio producer");
      offset += n;
    }
  }
  /** Audio thread: no waits, temporary views, allocations or fixed-quantum assumption. */
  read(left2, right2) {
    const queued = this.availableFrames;
    const available = Math.min(queued, left2.length, right2.length);
    const remaining = queued - available;
    if (remaining < this.lowWater) {
      this.lowWater = remaining;
      Atomics.store(this.control, CTRL.lowWater, remaining);
    }
    let offset = 0;
    while (offset < available) {
      const n = Math.min(available - offset, CHUNK);
      this.ring.pop(this.scratch, 2 * n);
      for (let i = 0; i < n; i++) {
        left2[offset + i] = this.scratch[2 * i];
        right2[offset + i] = this.scratch[2 * i + 1];
      }
      offset += n;
    }
    if (offset < left2.length) left2.fill(0, offset);
    if (offset < right2.length) right2.fill(0, offset);
    return offset;
  }
  publishPlayback(frames, contextOffset) {
    Atomics.add(this.control, CTRL.playSeq, 1);
    Atomics.store(this.control, CTRL.playLo, frames >>> 0);
    Atomics.store(this.control, CTRL.playHi, Math.floor(frames / 4294967296));
    Atomics.store(this.control, CTRL.offsetLo, contextOffset >>> 0);
    Atomics.store(this.control, CTRL.offsetHi, Math.floor(contextOffset / 4294967296));
    Atomics.add(this.control, CTRL.playSeq, 1);
  }
  readPlayback() {
    for (let attempt = 0; attempt < 4; attempt++) {
      const sequence = Atomics.load(this.control, CTRL.playSeq);
      const hi = Atomics.load(this.control, CTRL.playHi), lo = Atomics.load(this.control, CTRL.playLo) >>> 0;
      const offsetHi = Atomics.load(this.control, CTRL.offsetHi), offsetLo = Atomics.load(this.control, CTRL.offsetLo) >>> 0;
      if ((sequence & 1) === 0 && Atomics.load(this.control, CTRL.playSeq) === sequence) {
        this.lastPlayback = hi * 4294967296 + lo;
        this.lastContextOffset = offsetHi < 0 ? void 0 : offsetHi * 4294967296 + offsetLo;
        return;
      }
    }
  }
  get outputFrames() {
    this.readPlayback();
    return this.lastPlayback;
  }
  get contextFrameOffset() {
    this.readPlayback();
    return this.lastContextOffset;
  }
  /** One writer per histogram. Fine bins below 2 ms, then 128 us and 1024 us bins; overflow uses the observed maximum. */
  recordMicros(side, microseconds) {
    const group = side === "producer" ? 0 : 1;
    const duration = Math.max(0, Math.ceil(microseconds));
    const bin = timeBin(duration);
    if (duration > Atomics.load(this.maxMicros, group)) Atomics.store(this.maxMicros, group, duration);
    Atomics.add(this.hist, group * BINS + bin, 1);
  }
  timing(side) {
    const group = side === "producer" ? 0 : 1, offset = group * BINS;
    let samples = 0;
    for (let i = 0; i < BINS; i++) samples += Atomics.load(this.hist, offset + i) >>> 0;
    const maxUs = Atomics.load(this.maxMicros, group) >>> 0;
    let accumulated = 0, p99UpperUs = 0;
    for (let i = 0; samples > 0 && i < BINS; i++) {
      accumulated += Atomics.load(this.hist, offset + i) >>> 0;
      if (accumulated >= Math.ceil(samples * 0.99)) {
        p99UpperUs = i === BINS - 1 ? maxUs : Math.min(maxUs, upperMicros(i));
        break;
      }
    }
    return { samples, p99UpperUs, maxUs };
  }
  wake() {
    Atomics.add(this.control, CTRL.wake, 1);
    Atomics.notify(this.control, CTRL.wake, 1);
  }
};

// src/transport/events.ts
var before = (a, b) => a.frame < b.frame || a.frame === b.frame && a.order < b.order;
var channelLength = (status2) => (status2 & 224) === 192 ? 2 : 3;
function checkPacket(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) throw new RangeError("Expected a complete MIDI packet");
  const status2 = bytes[0];
  if (status2 === 240) {
    if (bytes.length < 2 || bytes[bytes.length - 1] !== 247) throw new RangeError("Unterminated SysEx");
  } else if (status2 < 128 || status2 >= 240 || bytes.length !== channelLength(status2)) {
    throw new RangeError("Expected a complete channel-voice message or SysEx");
  }
  const end = bytes.length - (status2 === 240 ? 1 : 0);
  for (let i = 1; i < end; i++) if (bytes[i] >= 128) throw new RangeError("Status byte inside MIDI data");
}
var FrameQueue = class {
  constructor(capacity = 8192, byteCapacity = 1024 * 1024) {
    this.capacity = capacity;
    this.byteCapacity = byteCapacity;
  }
  capacity;
  byteCapacity;
  heap = [];
  sequence = 0;
  queuedBytes = 0;
  lateEvents = 0;
  droppedBatches = 0;
  get size() {
    return this.heap.length;
  }
  get nextFrame() {
    return this.heap[0]?.frame ?? Infinity;
  }
  schedule(batch) {
    let total = this.queuedBytes;
    try {
      if (!Array.isArray(batch) || this.size + batch.length > this.capacity) throw new RangeError("MIDI event queue full");
      for (const { frame, bytes } of batch) {
        if (!Number.isSafeInteger(frame) || frame < 0) throw new RangeError("Invalid event frame");
        if (total + bytes.length > this.byteCapacity) throw new RangeError("MIDI byte queue full");
        checkPacket(bytes);
        total += bytes.length;
      }
    } catch (error) {
      this.droppedBatches++;
      throw error;
    }
    for (const event of batch) {
      const entry = { frame: event.frame, bytes: Uint8Array.from(event.bytes), order: this.sequence++ };
      let at = this.heap.length;
      while (at > 0) {
        const parent = at - 1 >>> 1;
        if (!before(entry, this.heap[parent])) break;
        this.heap[at] = this.heap[parent];
        at = parent;
      }
      this.heap[at] = entry;
    }
    this.queuedBytes = total;
  }
  takeDue(frame) {
    const first = this.heap[0];
    if (!first || first.frame > frame) return void 0;
    if (first.frame < frame) this.lateEvents++;
    this.queuedBytes -= first.bytes.length;
    const tail = this.heap.pop();
    if (this.heap.length) {
      let at = 0;
      while (at * 2 + 1 < this.size) {
        let child = at * 2 + 1;
        if (child + 1 < this.size && before(this.heap[child + 1], this.heap[child])) child++;
        if (!before(this.heap[child], tail)) break;
        this.heap[at] = this.heap[child];
        at = child;
      }
      this.heap[at] = tail;
    } else this.sequence = 0;
    return first.bytes;
  }
  clear() {
    this.heap.length = 0;
    this.queuedBytes = this.sequence = 0;
  }
};
var MidiStream = class {
  constructor(maxBytes = 1024 * 1024) {
    this.maxBytes = maxBytes;
  }
  maxBytes;
  running = 0;
  pending = [];
  reset() {
    this.running = 0;
    this.pending = [];
  }
  push(bytes, frame, queue) {
    if (!(bytes instanceof Uint8Array) || bytes.byteLength > this.maxBytes) throw new RangeError("Invalid MIDI stream size");
    let running = this.running;
    let pending = this.pending.slice();
    const batch = [];
    for (const byte of bytes) {
      if (pending[0] === 240) {
        if (byte >= 128 && byte !== 247) throw new RangeError("Unexpected status inside SysEx");
        if (pending.length >= this.maxBytes) throw new RangeError("SysEx too long");
        pending.push(byte);
        if (byte !== 247) continue;
      } else if (byte >= 128) {
        if (byte > 240) throw new RangeError("Unsupported system MIDI status");
        pending = [byte];
        running = byte === 240 ? 0 : byte;
        continue;
      } else {
        if (!pending.length) {
          if (!running) throw new RangeError("MIDI data without running status");
          pending = [running];
        }
        pending.push(byte);
        if (pending.length !== channelLength(pending[0])) continue;
      }
      if (batch.length + queue.size >= queue.capacity) throw new RangeError("MIDI event queue full");
      batch.push({ frame, bytes: Uint8Array.from(pending) });
      pending = [];
    }
    queue.schedule(batch);
    this.running = running;
    this.pending = pending;
  }
};

// src/transport/session.ts
var Session = class {
  constructor(device, prerollFrames = 0) {
    this.device = device;
    this.prerollFrames = prerollFrames;
    if (!prerollFrames) return;
    const begin = performance.now(), left2 = new Float32Array(128), right2 = new Float32Array(128);
    try {
      for (let offset = 0; offset < prerollFrames; offset += 128) device.render(left2, right2, 0, Math.min(128, prerollFrames - offset));
      this.prerollMs = performance.now() - begin;
    } catch (error) {
      device.close();
      throw error;
    }
  }
  device;
  prerollFrames;
  frame = 0;
  queue = new FrameQueue();
  stream = new MidiStream();
  closed = false;
  prerollMs = 0;
  requireOpen() {
    if (this.closed) throw new Error("Synth is closed");
  }
  schedule(events) {
    this.requireOpen();
    this.queue.schedule(events);
  }
  send(bytes) {
    this.requireOpen();
    this.stream.push(bytes, this.frame, this.queue);
  }
  clear() {
    this.requireOpen();
    this.queue.clear();
    this.stream.reset();
  }
  /** MIDI the instrument sent since the last call (whole messages in render order), such as the JL8000's display
   *  and LED messages (0xF0 0x7D …); empty when there is none. VERIFIED: tests/panel.test.ts reads them offline. */
  takeMidiOut() {
    this.requireOpen();
    return this.device.takeMidiOut();
  }
  stats() {
    this.requireOpen();
    return { ...this.device.stats(), prerollFrames: this.prerollFrames, prerollMs: this.prerollMs, frame: this.frame, queuedEvents: this.queue.size, lateEvents: this.queue.lateEvents, droppedBatches: this.queue.droppedBatches };
  }
  renderInto(left2, right2, length = left2.length) {
    this.requireOpen();
    if (!Number.isSafeInteger(length) || length < 0 || left2.length < length || right2.length < length || !Number.isSafeInteger(this.frame + length)) throw new RangeError("Invalid stereo render range");
    let offset = 0;
    while (offset < length) {
      let due;
      while (due = this.queue.takeDue(this.frame)) this.device.midi(due);
      const count = Math.min(length - offset, this.queue.nextFrame - this.frame, 128);
      this.device.render(left2, right2, offset, count);
      this.frame += count;
      offset += count;
    }
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.queue.clear();
    this.stream.reset();
    this.device.close();
  }
};

// src/transport/worker.ts
var scope = self;
var session;
var pipe;
var initializing = false;
var closing = false;
var lastStats = 0;
var busyMs = 0;
var left = new Float32Array(CHUNK);
var right = new Float32Array(CHUNK);
function publishStats(now, force = false) {
  if (!session || !pipe) return;
  Atomics.store(pipe.produced, 0, BigInt(session.frame));
  Atomics.store(pipe.control, CTRL.queue, session.queue.size);
  Atomics.store(pipe.control, CTRL.late, session.queue.lateEvents);
  Atomics.store(pipe.control, CTRL.rejected, session.queue.droppedBatches);
  if (force || now - lastStats >= 250) {
    lastStats = now;
    scope.postMessage({ type: "stats", values: { ...session.stats(), renderBusyMs: busyMs } });
  }
}
function block() {
  const count = Math.min(CHUNK, pipe.writableFrames);
  if (!count) return;
  const started = performance.now();
  session.renderInto(left, right, count);
  pipe.write(left, right, count);
  const ended = performance.now();
  pipe.recordMicros("producer", (ended - started) * 1e3);
  busyMs += ended - started;
  const sent = session.takeMidiOut();
  if (sent.length) scope.postMessage({ type: "midi", bytes: sent }, [sent.buffer]);
  publishStats(ended);
}
function dispose() {
  closing = true;
  if (pipe) {
    Atomics.store(pipe.control, CTRL.active, -1);
    pipe.wake();
  }
  session?.close();
  session = void 0;
}
var yieldChannel = new MessageChannel();
var resume;
yieldChannel.port1.onmessage = () => {
  const callback = resume;
  resume = void 0;
  callback?.();
};
function yieldForCommands() {
  return new Promise((resolve) => {
    resume = resolve;
    yieldChannel.port2.postMessage(0);
  });
}
async function renderLoop() {
  try {
    while (!closing && pipe) {
      const observed = Atomics.load(pipe.control, CTRL.wake);
      if (pipe.writableFrames === 0) {
        if (typeof Atomics.waitAsync === "function") {
          const wait = Atomics.waitAsync(pipe.control, CTRL.wake, observed, 1e3);
          if (wait.async) await wait.value;
        } else await new Promise((resolve) => setTimeout(resolve, 2));
        continue;
      }
      const limit = Math.min(4, Math.ceil(pipe.writableFrames / CHUNK));
      for (let i = 0; i < limit && !closing; i++) block();
      await yieldForCommands();
    }
  } catch (error) {
    dispose();
    scope.postMessage({ type: "fatal", error: String(error) });
  }
}
async function start(cmd) {
  if (initializing || session || closing) throw new Error("Invalid worker initialization");
  initializing = true;
  pipe = new AudioPipe(cmd.pipe);
  const base = new URL(cmd.base);
  const device = cmd.model === "la303" ? await openLa303Device(cmd.rate, base, cmd.firmware.byteLength ? cmd.firmware : void 0) : cmd.model === "ls101" ? await openLs101Device(cmd.rate, base, cmd.preroll) : await openDevice(cmd.model, cmd.firmware, cmd.rate, base, cmd.mode, true, cmd.allowUnverified === true);
  if (closing) {
    device.close();
    throw new Error("Synth closed during initialization");
  }
  session = new Session(device, cmd.preroll);
  if (cmd.initialEvents) session.schedule(cmd.initialEvents);
  while (pipe.writableFrames > 0) block();
  publishStats(performance.now(), true);
  Atomics.store(pipe.control, CTRL.active, 1);
  void renderLoop();
}
scope.onmessage = async ({ data: cmd }) => {
  try {
    if (cmd.op === "init") await start(cmd);
    else if (cmd.op === "close") dispose();
    else {
      if (!session || closing) throw new Error("Synth is unavailable");
      if (cmd.op === "schedule") session.schedule(cmd.events);
      else if (cmd.op === "send") session.send(cmd.bytes);
      else session.clear();
      publishStats(performance.now());
    }
    scope.postMessage({ type: "ack", id: cmd.id });
  } catch (error) {
    if (cmd.op === "init") dispose();
    else publishStats(performance.now());
    scope.postMessage({ type: "ack", id: cmd.id, error: String(error) });
  }
};
