export { E as Engine, M as MOD_STEP, a as createEngine, f as fromTurn, l as load, m as modulated, r as render, t as toTurn } from './offline-VXfuVNh3.js';
export { g as graphInput, a as graphOutput, i as install, b as liveRack } from './live-YbiKcUuE.js';
export { d as defineProcessor } from './processor-BqWJ3tgZ.js';
export { i as instrument, a as isInstrument, t as takesMidi } from './instrument-DJ-kn8_9.js';
export { M as MIDI_CONTROL_OUTPUTS, a as MeterMap, b as MidiControl, d as MusicalClock, P as PreparedRack, R as RACK_INPUT, e as RACK_OUTPUT, f as RackSlot, T as TempoMap, g as checkSteps, c as compileRack, h as draw, i as gridFrame, m as meterChannels, r as renderRack, s as stepLevel, j as stepSignal, k as tapTempo, t as telemetryOf } from './rack-Ch47PtQT.js';
import { s as stereoLevels } from './response-BDGY0K5w.js';
export { d as decayTime, a as dftAt, h as harmonics, m as measureResponse } from './response-BDGY0K5w.js';
import { a as assetHash } from './rack-file-B3q6iZ6c.js';
export { R as RACK_EXTENSION, b as RACK_FORMAT, c as RACK_VERSION, r as rackOf, d as readRackFile, w as writeRackFile } from './rack-file-B3q6iZ6c.js';
export { b as bakeCurve, c as checkCurve, a as curveShape, d as curveSignal, e as envelopeCurve, f as envelopeOf, g as evaluateCurve, l as lookupCurve } from './curve-Dg1i1S5q.js';
export { C as Control, R as RECORD, d as RingBuffer, e as RingReader, a as audioRings, c as controlRing } from './rings-DK5myeUe.js';
export { R as RESET, p as paramId, r as ramp } from './spec-Bbndk8nJ.js';
import { d as decodeWav, e as encodeWav } from './wav-Dc3-hq9n.js';
export { P as PcmStore } from './wav-Dc3-hq9n.js';
export { M as MidiStore } from './midi-DGqWhhPE.js';
export { P as PPQ, T as TICKS_PER_SECOND, r as readSmf, w as writeSmf } from './smf-VyLQKsY_.js';
export { T as Transport, n as nextPass, p as passFrom, a as positionIn, s as span, b as startAt } from './transport-5-UTybTM.js';
export { B as BEND_RANGE, M as MidiVoice, V as VOICES, v as voiceFrame } from './voice-BN2GhCh6.js';
export { A as ALGORITHMS, K as KEYS, M as MidiTransformer, S as SCALES, T as TUNING, q as quantize } from './transform-DBLdYLBj.js';
export { A as ARP_VELOCITY, a as ArpNotes } from './arp-notes-Dd9P-lSB.js';
import './protocol-BsO-_d7a.js';

const DUCK = 10 ** (-15 / 20);
const trancePump = {
  id: "trance-pump",
  version: 1,
  name: "Trance Pump",
  processors: [],
  rack: {
    nodes: [
      {
        id: "pump",
        kind: "curve",
        sync: "project",
        curve: { format: "defuss-curve", version: 1, domain: "unipolar", rate: { beats: 1 }, points: [
          { id: "duck", x: 0, y: DUCK, segment: "power", power: 2 },
          { id: "back", x: 0.7, y: 1, segment: "hold" }
        ] }
      },
      { id: "level", kind: "gain", gain: 0, glide: 0 }
    ],
    audio: [{ from: "input", to: "level" }, { from: "level", to: "output" }],
    mod: [{ from: "pump", to: "level", param: "gain", amount: 1, range: { min: 0, max: 1, scale: { kind: "linear" } } }]
  }
};
const OCTAVES = 5, BASE = 300;
const acidMovement = {
  id: "acid-movement",
  version: 1,
  name: "Acid Movement",
  processors: ["filters/ladder_filter"],
  rack: {
    nodes: [
      { id: "filter", kind: "processor", processor: "filters/ladder_filter", params: { cutoff: BASE, resonance: 0.6, drive: 6, style: 1 } },
      {
        id: "envelope",
        kind: "curve",
        sync: "project",
        curve: { format: "defuss-curve", version: 1, domain: "unipolar", rate: { beats: 0.25 }, points: [
          { id: "hit", x: 0, y: 1, segment: "power", power: -2 },
          { id: "rest", x: 0.9, y: 0, segment: "hold" }
        ] }
      },
      { id: "accents", kind: "steps", pattern: { format: "defuss-steps", version: 1, division: 0.25, steps: [{ level: 1 }, { level: 0 }, { level: 0.5 }, { level: 0 }], seed: 1 } }
    ],
    audio: [{ from: "input", to: "filter" }, { from: "filter", to: "output" }],
    mod: [
      { from: "envelope", to: "filter", param: "cutoff", amount: 0.5, range: { min: BASE, max: BASE * 2 ** OCTAVES, scale: { kind: "exponential" } } },
      { from: "accents", to: "filter", param: "cutoff", amount: 0.1, range: { min: BASE, max: BASE * 2 ** OCTAVES, scale: { kind: "exponential" } } }
    ]
  }
};
const randomFilter = (id, name, style) => ({
  id,
  version: 1,
  name,
  processors: ["modulators/random_lfo", "filters/trapezoidal_svf"],
  rack: {
    nodes: [
      { id: "random", kind: "processor", processor: "modulators/random_lfo", params: { sync: 0, style, seed: 1 }, sync: { frequency: { beats: 0.5, unit: "Hz" } } },
      { id: "filter", kind: "processor", processor: "filters/trapezoidal_svf", params: { mode: 0, cutoff: 1200, q: 1.2 } }
    ],
    audio: [{ from: "input", to: "filter" }, { from: "filter", to: "output" }],
    mod: [{ from: "random", to: "filter", param: "cutoff", amount: 1 / Math.log2(4800 / 300), range: { min: 300, max: 4800, scale: { kind: "exponential" } }, map: "signed" }]
  }
});
const randomHold = randomFilter("random-hold", "Random Hold", 1);
const smoothRandom = randomFilter("smooth-random", "Smooth Random", 0);
const gatedReverb = {
  id: "gated-reverb",
  version: 1,
  name: "Gated Reverb",
  processors: ["effects/reverb", "effects/sidechain_gate"],
  rack: {
    nodes: [
      { id: "room", kind: "processor", processor: "effects/reverb", params: { wet: 1, decay: 2, size: 0.6, highCutoff: 100 } },
      { id: "gate", kind: "processor", processor: "effects/sidechain_gate", params: { threshold: -24, hysteresis: 12, attack: 5e-4, hold: 0.18, release: 0.03, range: -80 } },
      { id: "return", kind: "gain", gain: 0.7 }
    ],
    audio: [
      { from: "input", to: "output" },
      { from: "input", to: "room" },
      { from: "room", to: "gate" },
      { from: "input", to: "gate", port: "key" },
      { from: "gate", to: "return" },
      { from: "return", to: "output" }
    ]
  }
};
const reverbSend = {
  id: "reverb-send",
  version: 1,
  name: "Reverb Send",
  processors: ["effects/reverb"],
  rack: {
    nodes: [{ id: "send", kind: "gain", gain: 0.5 }, { id: "room", kind: "processor", processor: "effects/reverb", params: { wet: 1, decay: 3, size: 0.7 } }],
    audio: [{ from: "input", to: "output" }, { from: "input", to: "send" }, { from: "send", to: "room" }, { from: "room", to: "output" }]
  }
};
function freezeEvents(frame, on, restore = {}) {
  return [
    { frame, kind: "base", node: "send", param: "gain", value: on ? 0 : restore.send ?? 0.5 },
    { frame, kind: "base", node: "room", param: "decay", value: on ? 100 : restore.decay ?? 3 }
  ];
}
const stamps = {
  [trancePump.id]: trancePump,
  [acidMovement.id]: acidMovement,
  [randomHold.id]: randomHold,
  [smoothRandom.id]: smoothRandom,
  [gatedReverb.id]: gatedReverb,
  [reverbSend.id]: reverbSend
};

const CROSSOVER = "filters/linkwitz_riley_filter";
function splitBands(id, from, [low, high], into) {
  if (!(low >= 20 && high > low && high <= 2e4)) throw new RangeError(`splitBands: crossovers ${low} and ${high} Hz need 20 <= low < high <= 20000`);
  const split1 = `${id}.split1`, allpass = `${id}.lowAllpass`, split2 = `${id}.split2`;
  const crossover = (node, cutoff) => ({ id: node, kind: "processor", processor: CROSSOVER, params: { cutoff } });
  return {
    nodes: [crossover(split1, low), crossover(allpass, high), crossover(split2, high)],
    audio: [
      { from, to: split1 },
      { from: split1, to: allpass },
      { from: split1, channel: 2, to: split2 },
      { from: allpass, to: into[0] },
      { from: allpass, channel: 2, to: into[0] },
      { from: split2, to: into[1] },
      { from: split2, channel: 2, to: into[2] }
    ]
  };
}

function slotGain(slot, slots) {
  const soloed = slots.some((s) => s.solo);
  return slot.mute || soloed && !slot.solo ? 0 : slot.level ?? 1;
}
function mixSlots(slots, into) {
  const ids = /* @__PURE__ */ new Set(), nodes = [], audio = [];
  for (const slot of slots) {
    if (ids.has(slot.id)) throw new RangeError(`mixSlots: two slots are called ${slot.id}`);
    ids.add(slot.id);
    const level = `${slot.id}.level`, pan = `${slot.id}.pan`;
    nodes.push({ id: level, kind: "gain", gain: slotGain(slot, slots) }, { id: pan, kind: "pan", pan: slot.pan ?? 0 });
    audio.push({ from: slot.from, to: level }, { from: level, to: pan }, { from: pan, to: into });
    if (slot.send) {
      const send = `${slot.id}.send`;
      nodes.push({ id: send, kind: "gain", gain: slot.send.level });
      audio.push({ from: slot.send.pre ? slot.from : pan, to: send }, { from: send, to: slot.send.to });
    }
  }
  return { nodes, audio };
}
function mixEvents(slots, frame) {
  return slots.map((slot) => ({ frame, kind: "base", node: `${slot.id}.level`, param: "gain", value: slotGain(slot, slots) }));
}

function pitchControl(hz, confidence, o) {
  const min = o.confidence ?? 0.8, hold = Math.round((o.hold ?? Infinity) * o.sampleRate), fallback = (o.fallback ?? 60) / 127;
  if (!(min > 0 && min <= 1)) throw new RangeError("pitchControl: a confidence from 0 to 1");
  const note = new Float32Array(hz.length), voiced = new Float32Array(hz.length);
  let last = fallback, since = Infinity;
  for (let i = 0; i < hz.length; i++) {
    if (hz[i] > 0 && confidence[i] >= min) {
      last = (69 + 12 * Math.log2(hz[i] / 440)) / 127;
      since = 0;
      voiced[i] = 1;
    } else since++;
    note[i] = since <= hold ? last : fallback;
  }
  return { note, voiced };
}
function learnFloor(input, sampleRate, o) {
  const a = Math.round((o.from ?? 0) * sampleRate), b = o.to === void 0 ? input[0].length : Math.round(o.to * sampleRate);
  if (!(a >= 0 && b > a && b <= input[0].length)) throw new RangeError("learnFloor: a span inside the input");
  const { rmsDb } = stereoLevels(input.map((x) => x.subarray(a, b)));
  return { floorDb: Math.max(-100, ...rmsDb), sampleRate, inputId: o.inputId };
}
function floorParams(calibration, now) {
  if (calibration.inputId !== now.inputId || calibration.sampleRate !== now.sampleRate)
    throw new RangeError(`floorParams: learned on ${calibration.inputId} at ${calibration.sampleRate} Hz, not ${now.inputId} at ${now.sampleRate} Hz; learn the floor again`);
  return { low: Math.min(0, Math.max(-100, calibration.floorDb + (now.margin ?? 6))) };
}
function prefilteredFollower(id, from, o = {}) {
  const nodes = [], audio = [];
  let at = from;
  for (const [name, mode, cutoff] of [["highpass", 1, o.highpass], ["lowpass", 0, o.lowpass]]) {
    if (cutoff === void 0) continue;
    nodes.push({ id: `${id}.${name}`, kind: "processor", processor: "filters/trapezoidal_svf", params: { mode, cutoff } });
    audio.push({ from: at, to: `${id}.${name}` });
    at = `${id}.${name}`;
  }
  nodes.push({ id, kind: "processor", processor: "modulators/envelope_follower", params: { ...o.params } });
  audio.push({ from: at, to: id });
  return { nodes, audio };
}

async function analysisKey(recording, analysis) {
  const settings = Object.keys(analysis.settings ?? {}).sort().map((k) => [k, analysis.settings[k]]);
  return `${analysis.name}@${analysis.version}:${await assetHash(recording)}:${JSON.stringify(settings)}`;
}
async function cachedAnalysis(store, recording, analysis, run) {
  const key = await analysisKey(recording, analysis), hit = await store.get(key);
  if (hit !== void 0) return hit;
  const result = await run();
  await store.set(key, result);
  return result;
}

function prepareSample(recording, cut = {}) {
  const { sampleRate, channels } = recording, length = channels[0]?.length ?? 0;
  const a = Math.round((cut.start ?? 0) * sampleRate), b = cut.end === void 0 ? length : Math.round(cut.end * sampleRate);
  if (!(a >= 0 && b > a && b <= length)) throw new RangeError(`prepareSample: a cut from 0 to ${length / sampleRate} s, its start before its end`);
  let fade = Math.max(0, Math.round((cut.fade ?? 5e-3) * sampleRate));
  if (cut.loop) fade = Math.min(fade, a, b - a);
  else fade = Math.min(fade, b - a >> 1);
  const out = channels.map((x) => x.slice(a, b));
  for (const [c, y] of out.entries()) {
    const x = channels[c], n = y.length;
    if (cut.loop) {
      for (let i = 0; i < fade; i++) {
        const w = (i + 1) / (fade + 1);
        y[n - fade + i] = (1 - w) * y[n - fade + i] + w * x[a - fade + i];
      }
      continue;
    }
    if (y[0] !== 0) for (let i = 0; i < fade; i++) y[i] = y[i] * ((i + 1) / (fade + 1));
    if (y[n - 1] !== 0) for (let i = 0; i < fade; i++) y[n - 1 - i] = y[n - 1 - i] * ((i + 1) / (fade + 1));
  }
  return { sampleRate, channels: out };
}

const DYNAMIC_EQ = "effects/dynamic_eq";
const SIBILANCE = {
  /** Lower voices: the band from 4.5 kHz. */
  low: { type: 2, frequency: 4500, q: 0.7, threshold: -30, ratio: 6, range: -10, attack: 1e-3, release: 0.06, detectorFrequency: 5500, detectorQ: 2, mode: 0 },
  /** Higher voices: from 6.5 kHz. */
  high: { type: 2, frequency: 6500, q: 0.7, threshold: -30, ratio: 6, range: -10, attack: 1e-3, release: 0.06, detectorFrequency: 7500, detectorQ: 2, mode: 0 },
  /** The whole voice down while an ess sounds (wideband), for esses that a band cut would leave lisping. */
  wideband: { type: 0, frequency: 7e3, q: 1, threshold: -30, ratio: 4, range: -8, attack: 1e-3, release: 0.06, detectorFrequency: 7e3, detectorQ: 2, mode: 1 }
};
function dynamicEqRack(bands, o = {}) {
  if (bands.length < 1 || bands.length > 4) throw new RangeError("dynamicEqRack: 1 to 4 bands");
  const ids = bands.map((_, k) => `band${k + 1}`);
  const nodes = bands.map((params, k) => ({ id: ids[k], kind: "processor", processor: DYNAMIC_EQ, params }));
  const chain = ids.map((id, k) => ({ from: k ? ids[k - 1] : "input", to: id }));
  const last = ids[ids.length - 1];
  if (!o.delta) return { nodes, audio: [...chain, { from: last, to: "output" }] };
  return { nodes: [...nodes, { id: "invert", kind: "gain", gain: -1, glide: 0 }], audio: [...chain, { from: last, to: "invert" }, { from: "invert", to: "output" }, { from: "input", to: "output" }] };
}
async function learnThreshold(dynamicEq, band, input, sampleRate, o = {}) {
  const share = o.share ?? 0.5, margin = o.margin ?? 6;
  if (!(share > 0 && share < 1)) throw new RangeError("learnThreshold: a share between 0 and 1");
  const [l, r] = await dynamicEq.render({ sampleRate, input: [...input], params: { ...band, listen: 1 } });
  const frame = Math.max(1, Math.round(0.01 * sampleRate)), levels = [];
  for (let at = 0; at + frame <= l.length; at += frame) {
    let peak = 0;
    for (let i = at; i < at + frame; i++) peak = Math.max(peak, Math.abs(l[i]), Math.abs((r ?? l)[i]));
    levels.push(20 * Math.log10(Math.max(peak, 1e-6)));
  }
  if (!levels.length) throw new RangeError("learnThreshold: at least 10 ms of input");
  levels.sort((a, b) => a - b);
  const usual = levels[Math.min(levels.length - 1, Math.floor((1 - share) * levels.length))];
  return Math.min(0, Math.max(-60, usual + margin));
}

const SHAPER_PROCESSORS = [CROSSOVER, "modulators/envelope_follower"];
const unit = { min: 0, max: 1, scale: { kind: "linear" } };
const fail = (why) => {
  throw new RangeError(`shapers: ${why}`);
};
function clocked(id, curve, o) {
  const sync = o.sync ?? (o.retrigger ? "oneshot" : "project");
  if (o.retrigger && sync === "project") fail("a retriggered curve runs free or one-shot");
  const nodes = [{ id, kind: "curve", curve, sync }], audio = [], triggers = [];
  if (o.retrigger?.from === "midi") {
    nodes.push({ id: "keys", kind: "midi" });
    triggers.push({ from: "keys", to: id });
  } else if (o.retrigger?.from === "input") {
    const db = o.retrigger.thresholdDb ?? -24;
    if (!(db >= -50 && db <= -1)) fail("a retrigger threshold from -50 to -1 dB");
    nodes.push({ id: "detector", kind: "processor", processor: "modulators/envelope_follower", params: { attack: 1e-3, release: 0.05, detector: 0, low: 2 * db, high: 0 } });
    audio.push({ from: "input", to: "detector" });
    triggers.push({ from: "detector", to: id });
  }
  return { nodes, audio, triggers };
}
const depthOf = (o) => {
  if (o.depth !== void 0 && o.floorDb !== void 0) fail("depth or floorDb, not both");
  const depth = o.floorDb !== void 0 ? o.floorDb >= -120 && o.floorDb <= 0 ? 1 - 10 ** (o.floorDb / 20) : fail("floorDb from -120 to 0") : o.depth ?? 1;
  if (!(depth >= 0 && depth <= 1)) fail("depth from 0 to 1");
  return depth;
};
const checkCurveFor = (curve, what) => {
  if (curve.domain !== "unipolar") fail(`${what}: a unipolar curve`);
  if (curve.stereoPhase) fail(`${what}: one curve for both channels (no stereo phase)`);
};
function volumeShaperRack(o) {
  checkCurveFor(o.curve, "volumeShaperRack");
  const clock = clocked("shape", o.curve, o);
  if (!o.bands) {
    const depth2 = depthOf(o);
    return {
      nodes: [...clock.nodes, { id: "gain", kind: "gain", gain: 1 - depth2 }],
      audio: [...clock.audio, { from: "input", to: "gain" }, { from: "gain", to: "output" }],
      mod: [{ from: "shape", to: "gain", param: "gain", amount: depth2, range: unit }],
      triggers: clock.triggers
    };
  }
  const { crossovers, depth, curves } = o.bands, ids = ["low", "mid", "high"], shapes = ["shape", "shapeMid", "shapeHigh"];
  depth.forEach((d) => depthOf({ depth: d }));
  const nodes = [...clock.nodes], triggers = [...clock.triggers];
  if (curves) {
    curves.forEach((c) => checkCurveFor(c, "volumeShaperRack"));
    nodes[0] = { id: "shape", kind: "curve", curve: curves[0], sync: nodes[0].sync };
    for (const k of [1, 2]) {
      nodes.push({ id: shapes[k], kind: "curve", curve: curves[k], sync: nodes[0].sync });
      for (const t of clock.triggers) triggers.push({ ...t, to: shapes[k] });
    }
  }
  const split = splitBands("bands", "input", crossovers, ids);
  return {
    nodes: [...nodes, ...split.nodes, ...ids.map((id, k) => ({ id, kind: "gain", gain: 1 - depth[k] }))],
    audio: [...clock.audio, ...split.audio, ...ids.map((id) => ({ from: id, to: "output" }))],
    mod: ids.map((id, k) => ({ from: curves ? shapes[k] : "shape", to: id, param: "gain", amount: depth[k], range: unit })),
    triggers
  };
}
function widthShaperRack(o) {
  checkCurveFor(o.curve, "widthShaperRack");
  const clock = clocked("shape", o.curve, o), range = { min: 0, max: 4, scale: { kind: "linear" } };
  const check = ([a, b]) => a >= 0 && a <= 4 && b >= 0 && b <= 4 ? [a, b] : fail("widths from 0 to 4");
  const node = (id, r) => {
    const [from, to] = check(r);
    return { node: { id, kind: "width", width: from }, mod: { from: "shape", to: id, param: "width", amount: (to - from) / 4, range } };
  };
  if (!o.bands) {
    const w = node("width", o.range ?? [0, 2]);
    return { nodes: [...clock.nodes, w.node], audio: [...clock.audio, { from: "input", to: "width" }, { from: "width", to: "output" }], mod: [w.mod], triggers: clock.triggers };
  }
  const ids = ["low", "mid", "high"], split = splitBands("bands", "input", o.bands.crossovers, ids), bands = ids.map((id, k) => node(id, o.bands.ranges[k]));
  return {
    nodes: [...clock.nodes, ...split.nodes, ...bands.map((b) => b.node)],
    audio: [...clock.audio, ...split.audio, ...ids.map((id) => ({ from: id, to: "output" }))],
    mod: bands.map((b) => b.mod),
    triggers: clock.triggers
  };
}
function filterMovementRack(o) {
  const [low, high] = o.limits ?? [20, 2e4], processor = o.processor ?? "filters/trapezoidal_svf";
  if (!(low > 0 && high > low && o.cutoff >= low && o.cutoff <= high)) fail("limits 0 < low < high around the cutoff");
  if (!Number.isFinite(o.octaves)) fail("octaves");
  if (!!o.curve === !!o.follower) fail("a curve or a follower");
  const range = { min: low, max: high, scale: { kind: "exponential" } }, amount = o.octaves / Math.log2(high / low);
  if (Math.abs(amount) > 1) fail(`at most ${Math.log2(high / low).toFixed(2)} octaves within the limits`);
  const filter = { id: "filter", kind: "processor", processor, params: { ...o.params, cutoff: o.cutoff } };
  if (o.curve) {
    const clock = clocked("shape", o.curve, o), map = o.signed && o.curve.domain === "unipolar" ? { map: "signed" } : {};
    return {
      nodes: [...clock.nodes, filter],
      audio: [...clock.audio, { from: "input", to: "filter" }, { from: "filter", to: "output" }],
      mod: [{ from: "shape", to: "filter", param: "cutoff", amount, range, ...map }],
      triggers: clock.triggers
    };
  }
  const f = o.follower, keyed = f.keyHighpass !== void 0;
  const nodes = [filter, { id: "follower", kind: "processor", processor: "modulators/envelope_follower", params: { attack: f.attack ?? 5e-3, release: f.release ?? 0.1, detector: 0, low: f.lowDb ?? -48, high: 0 } }];
  if (keyed) nodes.push({ id: "key", kind: "processor", processor: "filters/trapezoidal_svf", params: { mode: 1, cutoff: f.keyHighpass } });
  return {
    nodes,
    audio: [{ from: "input", to: "filter" }, { from: "filter", to: "output" }, ...keyed ? [{ from: "input", to: "key" }, { from: "key", to: "follower" }] : [{ from: "input", to: "follower" }]],
    mod: [{ from: "follower", to: "filter", param: "cutoff", amount, range }]
  };
}
function pitchShaperRack(o) {
  return shiftRack(o, "semitones", 24, o.semitones);
}
function formantShiftRack(o) {
  return shiftRack({ ...o, params: { ...o.params, semitones: 0 } }, "formantShift", 12, o.semitones);
}
function shiftRack(o, param, half, by) {
  if (!(Math.abs(by) <= half)) fail(`${param}: at most ${half} semitones`);
  const clock = clocked("shape", o.curve, o), map = o.signed && o.curve.domain === "unipolar" ? { map: "signed" } : {};
  return {
    nodes: [...clock.nodes, { id: "shifter", kind: "processor", processor: "effects/pitch_shifter", params: { ...o.params } }],
    audio: [...clock.audio, { from: "input", to: "shifter" }, { from: "shifter", to: "output" }],
    mod: [{ from: "shape", to: "shifter", param, amount: by / (2 * half), range: { min: -half, max: half, scale: { kind: "linear" } }, ...map }],
    triggers: clock.triggers
  };
}

function fs(caller) {
  const fs2 = globalThis.process?.getBuiltinModule?.("node:fs/promises");
  if (!fs2) throw new Error(`${caller}: files on disk need Node >= 22.3 or Bun`);
  return fs2;
}
async function readWav(path) {
  return decodeWav(await fs("readWav").readFile(path));
}
async function writeWav(path, sampleRate, channels) {
  await fs("writeWav").writeFile(path, encodeWav(sampleRate, channels));
}

export { CROSSOVER, DYNAMIC_EQ, SHAPER_PROCESSORS, SIBILANCE, acidMovement, analysisKey, assetHash, cachedAnalysis, decodeWav, dynamicEqRack, encodeWav, filterMovementRack, floorParams, formantShiftRack, freezeEvents, gatedReverb, learnFloor, learnThreshold, mixEvents, mixSlots, pitchControl, pitchShaperRack, prefilteredFollower, prepareSample, randomHold, readWav, reverbSend, slotGain, smoothRandom, splitBands, stamps, stereoLevels, trancePump, volumeShaperRack, widthShaperRack, writeWav };
