export { E as Engine, M as MOD_STEP, a as createEngine, f as fromTurn, l as load, m as modulated, r as render, t as toTurn } from './offline-Dqgk37bq.js';
export { d as defineProcessor, g as graphInput, a as graphOutput, i as install, l as liveRack } from './processor-xUGoLVik.js';
export { M as MIDI_CONTROL_OUTPUTS, f as MeterMap, g as MidiControl, h as MusicalClock, P as PreparedRack, i as RACK_INPUT, j as RACK_OUTPUT, k as RackSlot, T as TempoMap, e as bakeCurve, l as checkCurve, n as checkSteps, d as compileRack, o as curveSignal, p as draw, q as evaluateCurve, r as lookupCurve, m as meterChannels, s as renderRack, u as stepLevel, v as stepSignal, t as telemetryOf } from './rack-bSGUKsoI.js';
export { C as Control, R as RECORD, d as RingBuffer, e as RingReader, a as audioRings, c as controlRing } from './rings-DeOlI-Em.js';
export { R as RESET, p as paramId, r as ramp } from './spec-Bbndk8nJ.js';
import { d as decodeWav, e as encodeWav } from './wav-Dc3-hq9n.js';
export { P as PcmStore } from './wav-Dc3-hq9n.js';
export { M as MidiStore } from './midi-DGqWhhPE.js';
export { P as PPQ, T as TICKS_PER_SECOND, r as readSmf, w as writeSmf } from './smf-VyLQKsY_.js';
export { T as Transport, n as nextPass, p as passFrom, a as positionIn, s as span, b as startAt } from './transport-5-UTybTM.js';
export { B as BEND_RANGE, M as MidiVoice, V as VOICES, v as voiceFrame } from './voice-BN2GhCh6.js';
export { A as ALGORITHMS, K as KEYS, M as MidiTransformer, S as SCALES, T as TUNING, q as quantize } from './transform-DBLdYLBj.js';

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

export { decodeWav, encodeWav, readWav, writeWav };
