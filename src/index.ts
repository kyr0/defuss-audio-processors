/** Package root: the runtime every processor shares (engine, rings, control, graph bridges). Each processor is its own
 * entry point, so an app loads and fetches only the Wasm modules it imports. VERIFIED: pkgroll emits one dist file per
 * processor, each holding only its own Wasm URL. */

export { Engine, type Recording } from './engine.ts';
export { graphInput, graphOutput, install, liveRack, type Bridge, type Live, type LiveOptions, type LiveRack } from './live.ts';
export { createEngine, load, render, type Modulation, type RenderOptions } from './offline.ts';
export { fromTurn, MOD_STEP, modulated, toTurn, type ModOptions, type ParamRange, type Scale } from './modulation.ts';
export { defineProcessor, type Processor } from './processor.ts';
export { instrument, isInstrument, takesMidi, type InstrumentFacade, type InstrumentLive, type InstrumentOptions, type InstrumentProcessor, type InstrumentRenderOptions } from './instrument.ts';
// Musical time and editable curves (plans/01-existing-processors-20261210-bfd26955.md A2): pure, so a DAW can clock
// devices and play drawn curves on its transport.
export { gridFrame, MeterMap, tapTempo, MusicalClock, TempoMap, type ClockCommand, type GridPoint, type Loop, type MeterChange, type Span, type TempoSegment } from './clock.ts';
export { checkSteps, draw, stepLevel, stepSignal, type Step, type StepPattern } from './steps.ts';
export { acidMovement, freezeEvents, gatedReverb, randomHold, reverbSend, smoothRandom, stamps, trancePump, type Stamp } from './stamps.ts';
export { compileRack, meterChannels, PreparedRack, telemetryOf, RACK_INPUT, RACK_OUTPUT, RackSlot, renderRack, type ReplaceOptions, type ReplaceResult, type AudioCable, type ModCable, type PlanCable, type PlanNode, type RackDoc, type RackEvent, type RackNode, type RackOptions, type RackPlan, type RenderRackOptions, type TempoSync, type CurveSync, type TriggerCable } from './rack.ts';
export { CROSSOVER, splitBands, type BandSplit } from './bands.ts';
export { decayTime, dftAt, harmonics, measureResponse, stereoLevels, type ResponseOptions } from './response.ts';
export { mixEvents, mixSlots, slotGain, type MixSlot } from './mix.ts';
export { floorParams, learnFloor, pitchControl, prefilteredFollower, type FloorCalibration, type PitchControlOptions } from './analysis-control.ts';
export { analysisKey, cachedAnalysis, type AnalysisStore } from './analysis-cache.ts';
export { prepareSample, type SampleCut } from './samples.ts';
export { DYNAMIC_EQ, dynamicEqRack, learnThreshold, SIBILANCE } from './deesser.ts';
export { filterMovementRack, formantShiftRack, pitchShaperRack, SHAPER_PROCESSORS, volumeShaperRack, widthShaperRack, type FilterMovement, type PitchShaper, type Retrigger, type VolumeShaper, type WidthShaper } from './shapers.ts';
export { bakeCurve, checkCurve, curveShape, curveSignal, envelopeCurve, envelopeOf, evaluateCurve, lookupCurve, type BakedCurve, type Curve, type CurvePoint, type CurveSegment, type Envelope, type Handle } from './curve.ts';
export { audioRings, Control, controlRing, RECORD, RingReader, type ControlFollower } from './rings.ts';
/** The ringbuf.js class this package's rings use; producers and consumers of the rings may use it from any thread. */
export { RingBuffer } from 'ringbuf.js';
export { paramId, ramp, RESET, type ParamEvent, type ParamSpec, type ProcessorSpec, type ResetEvent, type TelemetrySpec, type MidiChange } from './spec.ts';
// The recorders' stores, codecs and transport (plans/2026-12-09_17-05_recorders.md): pure, so an app such as a DAW can
// keep and play takes without the recorder views.
export { PcmStore } from './recorders/pcm.ts';
export { MidiStore, type MidiMessage, type MidiNote } from './recorders/midi.ts';
export { readSmf, writeSmf, PPQ, TICKS_PER_SECOND } from './recorders/smf.ts';
export { decodeWav, encodeWav } from './recorders/wav.ts';
// WAV files on disk in Node and Bun; the root stays importable in browsers (src/files.ts)
export { readWav, writeWav } from './files.ts';
export { RACK_EXTENSION, RACK_FORMAT, RACK_VERSION, assetHash, rackOf, readRackFile, writeRackFile, type RackAsset, type RackFile, type RackPreset } from './rack-file.ts';
export { nextPass, passFrom, positionIn, span, startAt, type Pass, type Playback } from './recorders/passes.ts';
export { Transport, type Piece } from './recorders/transport.ts';
// MIDI into modules and the MIDI transformer (plans/2026-12-09_22-58_midi-producers-transformer.md): pure, so an app
// can play the producers from MIDI or transform MIDI without the views.
export { BEND_RANGE, MidiVoice, VOICES, voiceFrame, type VoiceEvent, type VoiceMap } from './midi/voice.ts';
export { MIDI_CONTROL_OUTPUTS, MidiControl, type MidiFilter } from './midi/control.ts';
export { ALGORITHMS, KEYS, MidiTransformer, quantize, SCALES, TUNING, type TimedMidi, type TransformSettings } from './midi/transform.ts';
export { ARP_VELOCITY, ArpNotes, type FramedMidi } from './midi/arp-notes.ts';
