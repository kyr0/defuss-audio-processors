/** How a module's controls look and behave on a card and in a window: the module tables the views read (moved from
 * site/catalog.ts on 2026-12-08, plans/2026-12-08_21-49_hero-rig-workflow.md P1). Pure data, no DOM.
 * VERIFIED: tests/site/catalog.test.ts checks the hidden parameters and the layouts against the specs. */
import { KEYS, TUNING } from '../midi/transform.ts';

/** The oscillators, which play a pulsed note pattern on their card by default (site/pulse.ts). */
export const OSCILLATORS: ReadonlySet<string> = new Set(['sine', 'saw', 'triangle', 'square']);

/** Modulators whose card plays an event pattern, offline and live (site/processor-card.ts, pattern()). */
export const PATTERNED: ReadonlySet<string> = new Set(['envelope', 'synth_lfo', 'random_lfo', 'trigger_random', 'portamento_slope']);

/** Parameters a card does not show: synth_lfo's custom shape is drawn by customShape events, not knobs. */
export const HIDDEN: Record<string, readonly string[]> = {
  synth_lfo: ['customPoints', 'customIndex', 'customX', 'customY', 'customPower', 'customSmooth'],
  volume_shaper: ['customPoints', 'customIndex', 'customX', 'customY', 'customPower', 'customSmooth'],
  // its card plays a melody that sends the triggers (site/demos.ts)
  legato_filter: ['trigger'],
  // the drum machines' triggers: their faces' pads strike them, and every write strikes, so no knob or cable moves them
  dm909: ['kick', 'rim', 'snare', 'clap', 'lowTom', 'midTom', 'highTom', 'closedHat', 'openHat', 'crash', 'ride'],
  dm808: ['bd', 'sd', 'lt', 'mt', 'ht', 'rs', 'cp', 'cb', 'cy', 'oh', 'ch'],
  // the LM-1's notes: its MIDI map writes them, a key then a velocity, and every noteOn write strikes
  lm1: ['key', 'noteOn', 'noteOff', 'allOff'],
  // its card shows one knob per type instead, each in that type's unit (src/ui/distortion-modes.ts)
  distortion: ['drive'],
  // the default pattern has 16 steps; 16 more knobs would crowd the card, and stepPattern() sets them in code
  step_gate: Array.from({ length: 16 }, (_, k) => `step${k + 17}`),
  // its card feeds it no input, so its value drives it (the input is for a parameter_producer, in code)
  interpolator: ['source'],
  // the card fills four slots
  mixer: ['in5', 'in6', 'in7', 'in8'],
  // the envelope editor sets the points (src/ui/points.ts)
  parameter_producer: ['points', ...Array.from({ length: 16 }, (_, k) => [`point${k + 1}Time`, `point${k + 1}Value`, `point${k + 1}Curve`]).flat()],
  // the card's on switch does it, crossfaded
  defuss_reverb: ['bypass'],
};

/** Modules whose view's figures carry every control (the drum machines' faces from their package): the rack shows none,
 * and the figures' knobs are the ones a cable moves. */
export const FACED: ReadonlySet<string> = new Set(['dm909', 'dm808']);

/** Parameters of 0 (off) and 1 (on) without value names, shown as a switch rather than a knob. */
export const SWITCHES: Record<string, readonly string[]> = { defuss_reverb: ['freeze', 'gainMatch'] };

/** Parameters that are events, not settings: a button sends them. */
export const EVENTS: Record<string, { label: string; value: number; hold?: boolean }[]> = {
  gate: [{ label: 'Gate', value: 1, hold: true }],
  noteOn: [{ label: 'Note on', value: 1 }],
  kill: [{ label: 'Kill', value: 1 }],
  trigger: [{ label: 'Note on', value: 2 }, { label: 'Note off', value: 5 }],
  restart: [{ label: 'Restart', value: 1 }],
  // volume_shaper: beat 0 of the bar now, as a host sends it at a bar line
  position: [{ label: 'Sync', value: 0 }],
};

/** The events an effect's card shows as buttons. */
export const EFFECT_EVENTS = new Set(['position']);

/** Whether parameter `name` is an event, not a setting, on a module played as `kind`: an effect's parameters share
 * names with the generators' events (stutter's gate is a length), so an effect has only the events named for
 * effects, and a meter and a recorder none. */
export const isEventParam = (name: string, kind: string) => !!EVENTS[name] && (kind !== 'effect' || EFFECT_EVENTS.has(name)) && kind !== 'meter' && !kind.endsWith('recorder');

/** The events a parameter cable fires (requested 2026-12-12; modulation.ts ModOptions): a signal from 0.5 up holds
 * an envelope's gate and its rise fires a note-on, a restart or a kill, so a step gate or an LFO opens an envelope or
 * restarts an arp. Not the legato filter's trigger (its values 2 and 5 are note-on and note-off) nor the volume
 * shaper's position (a value, 0 for the bar's start). */
export const CABLE_EVENTS: ReadonlySet<string> = new Set(['gate', 'noteOn', 'kill', 'restart']);

/** Whether a parameter cable fires parameter `name` of a module played as `kind` as an event. */
export const cableEvent = (name: string, kind: string) => CABLE_EVENTS.has(name) && isEventParam(name, kind);

/** Parameters a cable moves though their knobs turn in whole steps (INTEGER), because the modules take any value: an
 * oscillator's or an LFO's note, a tempo, portamento's notes (requested 2026-12-12: an arp could not play a note). */
export const CABLE_WHOLE: ReadonlySet<string> = new Set(['note', 'bpm', 'target', 'source']);

/** Starting values that make a module audible on the example recordings; the knobs reset (double click) to the
 * spec's defaults. */
export const PRESETS: Record<string, Record<string, number>> = {
  // the interpolator's static value in, as requested (2026-12-07: "a static value fed in (e.g. 33)")
  interpolator: { value: 33, time: 0.5 },
  // a range of MIDI notes, so the values are heard: C3, G3, D4, A4 in fifths
  arp: { from: 48, to: 72, step: 7 }, parameter_producer: { from: 48, to: 72, step: 7 },
  // the song in stereo and the voice in mono over it; the groove and the phase trap wait
  mixer: { in1: 2, in3: 1 },
  adaa_saturate: { drive: 6 }, distortion: { drive: 12 }, limiter: { ceiling: -9 }, gate: { threshold: -24, hysteresis: 3, hold: 0.01, release: 0.05 },
  // the groove's kicks open the keys, which fall 30 dB between them
  sidechain_gate: { threshold: -18, hysteresis: 6, hold: 0.03, release: 0.06, range: -30 },
  reverb: { wet: 0.35, decay: 2.5 }, decimator: { oversampling: 2 }, upsampler: { oversampling: 2 },
  svf_filter: { cutoff: 800, resonance: 0.6 }, ladder_filter: { cutoff: 800, resonance: 0.6 }, sallen_key_filter: { cutoff: 800, resonance: 0.6 },
  dirty_filter: { cutoff: 800, resonance: 0.6 }, diode_filter: { cutoff: 800, resonance: 0.6 }, onepole_filter: { cutoff: 500 },
  trapezoidal_svf: { cutoff: 800, q: 2 }, equalizer: { lowGain: 6, bandGain: 6, highGain: 4 },
  envelope: { attack: 0.02, decay: 0.4, sustain: 0.4, release: 0.5 }, random_lfo: { sync: 0, frequency: 8 }, portamento_slope: { time: 0.3, notesHeld: 2, target: 67 },
  noise: { level: -24 },
  // The EDM modules, with the settings their authors measured on these recordings (the units' handoffs, 2026-12-05).
  sidechain_compressor: { threshold: -30, ratio: 10, attack: 0.002, release: 0.15 },
  transient_shaper: { attack: 0.7, sustain: -0.5, output: -6 },
  envelope_follower: { attack: 0.002, release: 0.15, low: -40, high: -6, invert: 1 },
  dynamic_eq: { type: 2, frequency: 4000, q: 0.707, threshold: -40, ratio: 10, range: -18, attack: 0.001, release: 0.1, detectorFrequency: 8000, detectorQ: 1 },
  parametric_eq: { b1Type: 4, b1Frequency: 80, b3Type: 1, b3Gain: -6, b3Q: 1.4, b6Type: 1, b6Gain: 8, b6Q: 2, b7Type: 3, b7Gain: 6 },
  clipper: { drive: 12, knee: 0.3 },
  // the voice from 1.5 kHz at full drive and amount: the keys hold -61 dBFS RMS above 3 kHz, too little to excite audibly;
  // this raises the voice's content above 8 kHz by 6.2 dB at the 2x default (5.8 dB at 1x; measured 2026-12-06, the user's choice)
  exciter: { frequency: 1500, amount: 1, drive: 24, even: 0.5 },
  // wide highs over a narrow low-mid and a mono bass, the usual master imaging
  stereo_imager: { width: 1, monoBelow: 120, lowWidth: 0.5, highWidth: 1.6, lowCrossover: 250, highCrossover: 4000 },
  // measured on the keys with the groove as key (tmp/carve.ts of the q-dynamics unit): -8.1 dB below 200 Hz in kick beats
  sidechain_eq: { frequency: 150, q: 0.7, range: -12, threshold: -30, ratio: 10, release: 0.1, detectorFrequency: 130, detectorQ: 4 },
  // the keys are 100 BPM with chords from frame 0: the duck pumps them on every beat
  volume_shaper: { bpm: 100 },
  frequency_shifter: { shift: 4, mix: 0.5, feedback: 0.6, spread: 1 },
  tape_stop: { stopTime: 1, startTime: 0.5 },
  stutter: { bpm: 100, division: 3, pitch: 1 },
  pitch_shifter: { semitones: 12 },
};

/** Parameters a module reads for one value of another only: the card shows their control while that value is set. */
export const WHEN: Record<string, Record<string, [string, number]>> = {
  noise: { density: ['color', 5] },
  // the MIDI transformer shows the controls of the algorithm chosen (src/midi/transform.ts ALGORITHMS)
  midi_transformer: Object.fromEntries([
    ...['key', 'scale'].map((n) => [n, ['algorithm', 0]]), ...['repeats', 'delay'].map((n) => [n, ['algorithm', 1]]),
    ...TUNING.map((n) => [n, ['algorithm', 2]]), ...['mode', 'timing', 'velocity', 'detune'].map((n) => [n, ['algorithm', 3]]),
  ]),
};

/** Labels that are not the parameter's name in words: the MIDI transformer's tuning knobs read C to B. */
export const LABELS: Record<string, Record<string, string>> = { midi_transformer: Object.fromEntries(TUNING.map((n, k) => [n, KEYS[k]!])) };

/** Whole-number parameters (voice counts, MIDI notes, seeds), by name in every module and by module where the name
 * also stands for a fraction elsewhere (synth_lfo's stereo is a phase offset, step_gate's a step count). */
export const INTEGER = new Set(['voices', 'seed', 'note', 'target', 'source', 'notesHeld', 'bpm', 'bits', 'repeats']);

export const INTEGER_IN: Record<string, readonly string[]> = { step_gate: ['steps', 'stereo'], vocoder: ['bands'], lm1: ['sound', 'transpose'], arp: ['octave'] };

/** Modules whose every parameter is a whole number: the defuss-va-synth instruments (src/instrument.ts), which round
 * what they are sent. */
export const WHOLE: ReadonlySet<string> = new Set(['jl8000', 'la303', 'ls101', 'vaccine_b']);

/** Solo and listen modes: a parameter value that plays one part of the signal (the imager's mid or side, the dynamic
 * EQ's detector band) on purpose at that part's own level. Match loudness would undo the level difference that the
 * mode exists to show, so site/routing.ts pauses the match while one is selected (decided 2026-12-06,
 * plans/2026-12-06_17-57_sound-controls-speed.md: on the keys the imager's mid and side played 1.4 dB apart with the
 * match on). The control carries the values as data-solo. */
export const SOLO: Record<string, Record<string, readonly number[]>> = { stereo_imager: { output: [1, 2] }, dynamic_eq: { listen: [1] }, sidechain_eq: { listen: [1] },
  clipper: { delta: [1] }, exciter: { listen: [1] } };

/** Parameters typed into a number field rather than turned on a knob. */
export const NUMBER_FIELDS: Record<string, readonly string[]> = { interpolator: ['value'], arp: ['from', 'to', 'step'], parameter_producer: ['from', 'to', 'step'] };
