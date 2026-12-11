export { E as Engine, M as MOD_STEP, a as createEngine, f as fromTurn, l as load, m as modulated, r as render, t as toTurn } from './offline-aYTj2ogD.js';
export { d as defineProcessor, g as graphInput, a as graphOutput, i as install, l as liveRack } from './processor-BYDhju-G.js';
export { M as MIDI_CONTROL_OUTPUTS, a as MeterMap, b as MidiControl, d as MusicalClock, P as PreparedRack, R as RACK_INPUT, e as RACK_OUTPUT, f as RackSlot, T as TempoMap, g as checkSteps, c as compileRack, h as draw, m as meterChannels, r as renderRack, s as stepLevel, i as stepSignal, t as telemetryOf } from './rack-Mi_CPAe0.js';
export { b as bakeCurve, c as checkCurve, a as curveShape, d as curveSignal, e as envelopeCurve, f as envelopeOf, g as evaluateCurve, l as lookupCurve } from './curve-Dg1i1S5q.js';
export { C as Control, R as RECORD, d as RingBuffer, e as RingReader, a as audioRings, c as controlRing } from './rings-DeOlI-Em.js';
export { R as RESET, p as paramId, r as ramp } from './spec-Bbndk8nJ.js';
import { d as decodeWav, e as encodeWav } from './wav-Dc3-hq9n.js';
export { P as PcmStore } from './wav-Dc3-hq9n.js';
export { M as MidiStore } from './midi-DGqWhhPE.js';
export { P as PPQ, T as TICKS_PER_SECOND, r as readSmf, w as writeSmf } from './smf-VyLQKsY_.js';
export { R as RACK_EXTENSION, a as RACK_FORMAT, b as RACK_VERSION, c as assetHash, r as rackOf, d as readRackFile, w as writeRackFile } from './rack-file-DK1azzs7.js';
export { T as Transport, n as nextPass, p as passFrom, a as positionIn, s as span, b as startAt } from './transport-5-UTybTM.js';
export { B as BEND_RANGE, M as MidiVoice, V as VOICES, v as voiceFrame } from './voice-BN2GhCh6.js';
export { A as ALGORITHMS, K as KEYS, M as MidiTransformer, S as SCALES, T as TUNING, q as quantize } from './transform-DBLdYLBj.js';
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

export { acidMovement, decodeWav, encodeWav, readWav, stamps, trancePump, writeWav };
