export { E as Engine, M as MOD_STEP, a as createEngine, f as fromTurn, l as load, m as modulated, r as render, t as toTurn } from './offline-Dqgk37bq.js';
export { d as defineProcessor, g as graphInput, a as graphOutput, i as install, l as liveRack } from './processor-B9lt1KQ9.js';
import { d as compileRack } from './rack-CN35i9QW.js';
export { M as MIDI_CONTROL_OUTPUTS, f as MeterMap, g as MidiControl, h as MusicalClock, P as PreparedRack, i as RACK_INPUT, j as RACK_OUTPUT, k as RackSlot, T as TempoMap, e as bakeCurve, l as checkCurve, n as checkSteps, o as curveSignal, p as draw, q as evaluateCurve, r as lookupCurve, m as meterChannels, s as renderRack, u as stepLevel, v as stepSignal, t as telemetryOf } from './rack-CN35i9QW.js';
export { C as Control, R as RECORD, d as RingBuffer, e as RingReader, a as audioRings, c as controlRing } from './rings-DeOlI-Em.js';
export { R as RESET, p as paramId, r as ramp } from './spec-Bbndk8nJ.js';
import { d as decodeWav, e as encodeWav } from './wav-Dc3-hq9n.js';
export { P as PcmStore } from './wav-Dc3-hq9n.js';
export { M as MidiStore } from './midi-DGqWhhPE.js';
export { P as PPQ, T as TICKS_PER_SECOND, r as readSmf, w as writeSmf } from './smf-VyLQKsY_.js';
export { T as Transport, n as nextPass, p as passFrom, a as positionIn, s as span, b as startAt } from './transport-5-UTybTM.js';
export { B as BEND_RANGE, M as MidiVoice, V as VOICES, v as voiceFrame } from './voice-BN2GhCh6.js';
export { A as ALGORITHMS, K as KEYS, M as MidiTransformer, S as SCALES, T as TUNING, q as quantize } from './transform-DBLdYLBj.js';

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
const stamps = { [trancePump.id]: trancePump, [acidMovement.id]: acidMovement };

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

const RACK_FORMAT = "defuss-rack";
const RACK_VERSION = 1;
const RACK_EXTENSION = ".drack";
async function dson() {
  try {
    return (await import('defuss-dson')).DSON;
  } catch {
    throw new Error("rack files need the package defuss-dson (an optional peer): bun add defuss-dson");
  }
}
const obj = (x) => typeof x === "object" && x !== null && !Array.isArray(x);
const fail = (why) => {
  throw new Error(`rack file: ${why}`);
};
function name(n, what) {
  const t = typeof n === "string" ? n.trim() : "";
  return t && t.length <= 80 ? t : fail(`${what} needs a name of 1 to 80 characters`);
}
function checkPresets(presets) {
  if (!obj(presets)) fail("presets is not an object of presets by id");
  const out = {};
  for (const [id, p] of Object.entries(presets)) {
    if (!id || !obj(p) || typeof p.processor !== "string" || !p.processor || !obj(p.params)) fail(`preset ${id} needs a processor and params`);
    const q = p, params = q.params;
    for (const [k, v] of Object.entries(params)) if (typeof v !== "number" || !Number.isFinite(v)) fail(`preset ${id}: ${k} is not a finite number`);
    out[id] = { name: name(q.name, `preset ${id}`), processor: q.processor, params };
  }
  return out;
}
function checkRack(rack, presets) {
  if (!obj(rack) || !Array.isArray(rack.nodes) || !Array.isArray(rack.audio)) fail("rack needs nodes and audio cables");
  const r = rack;
  if (r.mod !== void 0 && !Array.isArray(r.mod)) fail("rack: mod is not a list of cables");
  if (r.tempo !== void 0 && !Array.isArray(r.tempo)) fail("rack: tempo is not a list of segments");
  for (const n of r.nodes) {
    if (!obj(n) || typeof n.id !== "string" || typeof n.kind !== "string") fail("a node needs an id and a kind");
    const node = n;
    if (node.preset === void 0) continue;
    const p = presets[node.preset] ?? fail(`node ${node.id}: no preset ${String(node.preset)} in the file`);
    if (node.kind !== "processor" || node.processor !== p.processor) fail(`node ${node.id}: preset ${String(node.preset)} is for ${p.processor}`);
  }
  return rack;
}
function rackOf(file) {
  const nodes = file.rack.nodes.map((n) => {
    if (n.kind !== "processor" || n.preset === void 0) return n;
    const { preset, ...rest } = n, p = file.presets[preset] ?? fail(`node ${n.id}: no preset ${preset} in the file`);
    return { ...rest, params: { ...p.params, ...n.params } };
  });
  return { ...file.rack, nodes };
}
async function writeRackFile(rackName, rack, options = {}) {
  const presets = checkPresets(options.presets ?? {});
  const file = { format: RACK_FORMAT, version: RACK_VERSION, name: name(rackName, "a rack"), saved: options.saved ?? /* @__PURE__ */ new Date(), presets, rack: checkRack(rack, presets) };
  return (await dson()).stringify(file);
}
async function readRackFile(text, processors) {
  const DSON = await dson();
  let file;
  try {
    file = DSON.parse(text);
  } catch {
    fail("the text is not DSON");
  }
  if (!obj(file)) fail("not a rack file");
  const f = file;
  if (f.format === "defuss-patch") fail("this is a patch editor file (.dpatch): open it in the patch editor");
  if (f.format !== RACK_FORMAT) fail("not a rack file");
  if (!Number.isInteger(f.version) || f.version < 1) fail("no valid version");
  if (f.version > RACK_VERSION) fail(`version ${f.version} is newer than this version reads (${RACK_VERSION})`);
  const saved = f.saved instanceof Date && !Number.isNaN(f.saved.getTime()) ? f.saved : fail("no save date");
  const presets = checkPresets(f.presets ?? {});
  const out = { format: RACK_FORMAT, version: RACK_VERSION, name: name(f.name, "a rack"), saved, presets, rack: checkRack(f.rack, presets) };
  if (processors) await compileRack(rackOf(out), { sampleRate: 48e3, processors });
  return out;
}

export { RACK_EXTENSION, RACK_FORMAT, RACK_VERSION, acidMovement, compileRack, decodeWav, encodeWav, rackOf, readRackFile, readWav, stamps, trancePump, writeRackFile, writeWav };
