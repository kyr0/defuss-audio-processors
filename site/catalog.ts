/** The docs site's catalog: one card per export of package.json, rendered to static HTML at build time
 * (scripts/build-docs.ts). The page's script reads what it needs back from the cards' data attributes, so the page and
 * the package cannot disagree about a module's parameters. Pure: no file is read here but the module sources, for
 * their doc comments. Static HTML rather than cards rendered in the browser, so the shadcn components enhance them on
 * load like any page. VERIFIED: tests/site/catalog.test.ts checks one card per export, each with Live and Render, and
 * a control for every parameter a card shows. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ParamSpec, Processor } from '../src/index.ts';
import { BEAT_LENGTHS, BEATS } from './beats.ts';
import { AROUND, FILTER_ORDERS, MODES } from './distortion-modes.ts';
import { groups, shortName } from './layouts.ts';
import { transferMarkup } from './transfer.ts';
import { stepsMarkup, xyMarkup } from './pads.ts';
import { pointsMarkup } from './points.ts';
import { resonanceDb } from './units.ts';
import { highlighter } from './highlight.ts';
import { icon, MODULE_ICONS, SECTION_ICONS } from './icons.ts';
import { OSCILLATORS } from './pulse.ts';

/** How a card plays its module. Processors are typed by their I/O; tools have a kind of their own. */
export type Kind =
  | 'effect' | 'keyed' | 'generator' | 'modulator' | 'follower' | 'pitch' | 'events' | 'meter' | 'split' | 'match' | 'value' | 'steps' | 'mix'
  | 'fft' | 'tapping' | 'chords' | 'basic_pitch' | 'sung_notes' | 'resampler' | 'key' | 'tempo';

export interface Card {
  group: string;
  name: string;
  /** The export path below the package: "effects/reverb". */
  path: string;
  /** The processor's export name, or the tool's main entry. */
  symbol: string;
  kind: Kind;
  description: string;
  processor?: Processor;
  /** The import line highlighted (site/highlight.ts); the plain line without it. */
  importHtml?: string;
}

export const GROUPS = [
  { id: 'effects', title: 'Effects', blurb: 'Saturation, dynamics, EQ, modulation, stereo, pitch, delays, space and stutter.' },
  { id: 'filters', title: 'Filters', blurb: 'Filter models, crossovers and the resampling stages.' },
  { id: 'modulators', title: 'Modulators', blurb: 'Envelopes, LFOs, a trance gate, an envelope follower and an interpolator for automation. Most shape the gain of the input here, so you hear them; the interpolator plays its value as a note.' },
  { id: 'producers', title: 'Producers', blurb: 'Sources: noise, a sample player, and band-limited sine, saw, triangle and square oscillators.' },
  { id: 'utilities', title: 'Utilities', blurb: 'Meters, loudness matching, glide and voice logic, resampling.' },
  { id: 'analysis', title: 'Analysis', blurb: 'FFT, pitch, loudness, stereo correlation, taps, notes, chords, key and tempo, in Wasm.' },
] as const;

const TOOLS: Record<string, { kind: Kind; symbol: string }> = {
  'analysis/fft': { kind: 'fft', symbol: 'create' },
  'analysis/tapping': { kind: 'tapping', symbol: 'TapDetector' },
  'analysis/chords': { kind: 'chords', symbol: 'rankAudio' },
  'analysis/basic_pitch': { kind: 'basic_pitch', symbol: 'noteActivations' },
  'analysis/sung_notes': { kind: 'sung_notes', symbol: 'SungNotes' },
  'utilities/resampler': { kind: 'resampler', symbol: 'resample' },
  'analysis/key_detect': { kind: 'key', symbol: 'detectKey' },
  'analysis/tempo_detect': { kind: 'tempo', symbol: 'detectTempo' },
};

/** Processors whose output is not audio, or whose inputs are not one recording, by name. A keyed effect takes the
 * card's input and a second recording, its key (KEY_INPUTS); a follower is a modulator whose own input is the key and
 * whose output is the gain of the card's input. */
const KINDS: Record<string, Kind> = {
  envelope: 'modulator', synth_lfo: 'modulator', random_lfo: 'modulator', trigger_random: 'modulator', step_gate: 'modulator',
  envelope_follower: 'follower', sidechain_compressor: 'keyed', sidechain_eq: 'keyed', vocoder: 'keyed',
  portamento_slope: 'pitch', legato_filter: 'events', interpolator: 'value',
  // values for a parameter, heard as notes like the interpolator's (requested 2026-12-07)
  arp: 'steps', parameter_producer: 'steps',
  // eight slots its card fills with recordings of its own (site/processor-card.ts, MIX_SLOTS)
  mixer: 'mix',
  peak_meter: 'meter', loudness_meter: 'meter', yin: 'meter', correlation_meter: 'meter',
  linkwitz_riley_filter: 'split', loudness_match: 'match',
};

/** Modulators whose card plays an event pattern, offline and live (site/processor-card.ts, pattern()). */
export const PATTERNED: ReadonlySet<string> = new Set(['envelope', 'synth_lfo', 'random_lfo', 'trigger_random', 'portamento_slope']);

/** Parameters a card does not show: synth_lfo's custom shape is drawn by customShape events, not knobs. */
const HIDDEN: Record<string, readonly string[]> = {
  synth_lfo: ['customPoints', 'customIndex', 'customX', 'customY', 'customPower', 'customSmooth'],
  volume_shaper: ['customPoints', 'customIndex', 'customX', 'customY', 'customPower', 'customSmooth'],
  // its card plays a melody that sends the triggers (site/demos.ts)
  legato_filter: ['trigger'],
  // its card shows one knob per type instead, each in that type's unit (site/distortion-modes.ts)
  distortion: ['drive'],
  // the default pattern has 16 steps; 16 more knobs would crowd the card, and stepPattern() sets them in code
  step_gate: Array.from({ length: 16 }, (_, k) => `step${k + 17}`),
  // its card feeds it no input, so its value drives it (the input is for a parameter_producer, in code)
  interpolator: ['source'],
  // the card fills four slots
  mixer: ['in5', 'in6', 'in7', 'in8'],
  // the envelope editor sets the points (site/points.ts)
  parameter_producer: ['points', ...Array.from({ length: 16 }, (_, k) => [`point${k + 1}Time`, `point${k + 1}Value`, `point${k + 1}Curve`]).flat()],
};

/** Parameters that are events, not settings: a button sends them. */
const EVENTS: Record<string, { label: string; value: number; hold?: boolean }[]> = {
  gate: [{ label: 'Gate', value: 1, hold: true }],
  noteOn: [{ label: 'Note on', value: 1 }],
  kill: [{ label: 'Kill', value: 1 }],
  trigger: [{ label: 'Note on', value: 2 }, { label: 'Note off', value: 5 }],
  restart: [{ label: 'Restart', value: 1 }],
  // volume_shaper: beat 0 of the bar now, as a host sends it at a bar line
  position: [{ label: 'Sync', value: 0 }],
};
/** The events an effect's card shows as buttons. */
const EFFECT_EVENTS = new Set(['position']);

/** Starting values that make a module audible on the example recordings; the knobs reset (double click) to the
 * spec's defaults. */
const PRESETS: Record<string, Record<string, number>> = {
  // the interpolator's static value in, as requested (2026-12-07: "a static value fed in (e.g. 33)")
  interpolator: { value: 33, time: 0.5 },
  // a range of MIDI notes, so the values are heard: C3, G3, D4, A4 in fifths
  arp: { from: 48, to: 72, step: 7 }, parameter_producer: { from: 48, to: 72, step: 7 },
  // the song in stereo and the voice in mono over it; the groove and the phase trap wait
  mixer: { in1: 2, in3: 1 },
  adaa_saturate: { drive: 6 }, distortion: { drive: 12 }, limiter: { ceiling: -9 }, gate: { threshold: -24, hysteresis: 3, hold: 0.01, release: 0.05 },
  reverb: { wet: 0.35, decay: 2.5 }, plate: { decay: 2.5 }, decimator: { oversampling: 2 }, upsampler: { oversampling: 2 },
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
const WHEN: Record<string, Record<string, [string, number]>> = { noise: { density: ['color', 5] } };

/** Whole-number parameters (voice counts, MIDI notes, seeds), by name in every module and by module where the name
 * also stands for a fraction elsewhere (synth_lfo's stereo is a phase offset, step_gate's a step count). */
const INTEGER = new Set(['voices', 'seed', 'note', 'target', 'source', 'notesHeld', 'bpm', 'bits']);
const INTEGER_IN: Record<string, readonly string[]> = { step_gate: ['steps', 'stereo'], vocoder: ['bands'] };

/** Solo and listen modes: a parameter value that plays one part of the signal (the imager's mid or side, the dynamic
 * EQ's detector band) on purpose at that part's own level. Match loudness would undo the level difference that the
 * mode exists to show, so site/routing.ts pauses the match while one is selected (decided 2026-12-06,
 * plans/2026-12-06_17-57_sound-controls-speed.md: on the keys the imager's mid and side played 1.4 dB apart with the
 * match on). The control carries the values as data-solo. */
const SOLO: Record<string, Record<string, readonly number[]>> = { stereo_imager: { output: [1, 2] }, dynamic_eq: { listen: [1] }, sidechain_eq: { listen: [1] },
  clipper: { delta: [1] }, exciter: { listen: [1] } };

/** Cards that start on a recording of their own, each with its own input picker: time effects and the gate need short
 * sounds with silence between, which the dense page recordings lack; the drum effects and the tempo detector need a
 * beat; the keyed cards hear the keys under their key. VERIFIED: e2e/docs.ts measures the gate's preset closing on the
 * plucks (28% of the sounding 20 ms blocks, 2026-12-05). */
const CARD_INPUTS: Record<string, string> = {
  'effects/delay': 'plucks', 'effects/delay_line': 'plucks', 'effects/gate': 'plucks', 'effects/reverb': 'plucks', 'effects/plate': 'plucks',
  'effects/transient_shaper': 'groove', 'effects/clipper': 'groove', 'effects/dynamic_eq': 'groove', 'effects/tape_stop': 'groove', 'effects/stutter': 'groove',
  'effects/sidechain_compressor': 'keys', 'effects/vocoder': 'keys', 'modulators/envelope_follower': 'keys', 'effects/pitch_shifter': 'voice', 'effects/exciter': 'voice',
  'analysis/key_detect': 'keys', 'analysis/tempo_detect': 'groove',
  // its mid (the voice) and side (the keys' width) differ, so its mid and side outputs sound different
  'effects/stereo_imager': 'song',
};
/** The second recording of the keyed and follower cards, with its label: the sidechain compressor and the envelope
 * follower duck the keys on the groove's hits, the vocoder makes the keys speak with the voice. */
const KEY_INPUTS: Record<string, { label: string; recording: string }> = {
  'effects/sidechain_compressor': { label: 'Key', recording: 'groove' },
  // the kick of the groove carves the keys' low band (detector at 130 Hz, the start of the kick's pitch sweep)
  'effects/sidechain_eq': { label: 'Key', recording: 'groove' },
  'effects/vocoder': { label: 'Modulator', recording: 'voice' },
  'modulators/envelope_follower': { label: 'Key', recording: 'groove' },
};
/** The input picker's label where the card's input has a role of its own. */
const INPUT_LABELS: Record<string, string> = { 'effects/vocoder': 'Carrier' };
export const RECORDING_TITLES: [string, string][] = [['keys', 'Keys'], ['groove', 'Groove'], ['voice', 'Voice'], ['plucks', 'Plucks'], ['song', 'Song']];

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The first sentences of the doc comment before `marker` in `file` (the module's first doc comment without one),
 * without evidence notes, at most about 260 characters. */
export function describe(file: string, marker?: string): string {
  const text = readFileSync(file, 'utf8');
  const end = marker ? text.indexOf(marker) : -1;
  const comments = [...text.slice(0, end < 0 ? undefined : end).matchAll(/\/\*\*([\s\S]*?)\*\//g)];
  const body = (marker && end >= 0 ? comments.at(-1) : comments[0])?.[1] ?? '';
  const flat = body.replace(/^\s*\* ?/gm, '').replace(/\s+/g, ' ').trim();
  // Descriptions say what a module does, and the page does not name the synthesizer the ports come from (requested
  // 2026-12-05 and 2026-12-06); THIRD_PARTY.txt credits its author. "Vital's chorus" reads "Chorus", "with Vital's pass
  // blend" reads "with the pass blend", "Decimator ported from Vital: ..." reads "Decimator: ...", "a Vital voice-event
  // code" reads "a voice-event code".
  const sentences = flat.split(/(?<=\.)\s+(?=[A-Z`(])/).filter((s) => !/^(VERIFIED|HYPOTHESIS|UNKNOWN)\b/.test(s))
    .map((s) => s.replace(/^Vital's ("?)(\w)/, (_, q: string, c: string) => q + c.toUpperCase()).replace(/\bVital's /g, 'the ')
      .replace(/ ported from Vital\b/g, '').replace(/\bVital /g, ''));
  let out = '';
  for (const s of sentences) {
    if (out && out.length + s.length > 260) break;
    out += (out ? ' ' : '') + s;
  }
  return out.replace(/`([^`]+)`/g, '$1');
}

/** Every card, in the package's export order grouped as GROUPS. `load` imports an export path. */
export async function catalog(root: string, load: (path: string) => Promise<Record<string, unknown>>): Promise<Card[]> {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { exports: Record<string, unknown> };
  const cards: Card[] = [];
  for (const key of Object.keys(pkg.exports)) {
    if (key === '.' || key === './worklet') continue;
    const path = key.slice(2), [group, name] = path.split('/') as [string, string];
    const module = await load(path), file = join(root, 'src', `${path}.ts`);
    const tool = TOOLS[path];
    if (tool) {
      cards.push({ group, name, path, symbol: tool.symbol, kind: tool.kind, description: describe(file) });
      continue;
    }
    const entry = Object.entries(module).find(([k, v]) => !['spec', 'load', 'render', 'live'].includes(k) && (v as Processor)?.spec);
    if (!entry) throw new Error(`${path}: no processor export`);
    const [symbol, processor] = entry as [string, Processor];
    const { spec } = processor;
    const kind = KINDS[spec.name] ?? (spec.inputs === 0 ? 'generator' : 'effect');
    cards.push({ group, name, path, symbol, kind, processor, description: describe(file, `export const ${symbol}`) }); // also `export const x: Processor =`
  }
  const highlight = await highlighter();
  for (const card of cards) card.importHtml = highlight(importLine(card));
  const order = GROUPS.map((g) => g.id as string);
  return cards.sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group) || a.name.localeCompare(b.name));
}

/** The knob attributes for a parameter: its scale and readout from its unit and range. */
export function knobStyle(p: ParamSpec, integer = INTEGER.has(p.name)): { scale: string; format: string; unit: string; exponent?: number; step: string; origin?: number } {
  const step = integer ? '1' : 'any';
  const span = p.min > 0 && p.max / p.min >= 50;
  const origin = p.min < 0 && p.max > 0 ? 0 : undefined;
  switch (p.unit) {
    case 'Hz': return { scale: span ? 'exponential' : 'linear', format: 'si', unit: 'Hz', step };
    case 'note': return { scale: 'linear', format: 'note', unit: '', step };
    case 's': return p.min > 0 && span ? { scale: 'exponential', format: 'time', unit: '', step } : { scale: 'power', exponent: 3, format: 'time', unit: '', step };
    // Levels and thresholds over 60 dB or more: the useful settings sit near 0 dB, so the turn is finer there.
    case 'dB': case 'dBTP': return /^(threshold|range|ceiling|level)$/.test(p.name) && p.max - p.min >= 60
      ? { scale: 'power', exponent: 0.5, format: 'signed', unit: p.unit, step }
      : { scale: 'linear', format: 'signed', unit: p.unit, step, origin };
    case 'semitone': case 'semitones': case 'st': return { scale: 'linear', format: 'signed', unit: 'st', step, origin };
    case 'bpm': return { scale: 'exponential', format: 'number', unit: 'BPM', step };
    case 'ms': return { scale: 'linear', format: 'number', unit: 'ms', step };
    case '×': return { scale: 'exponential', format: 'number', unit: '×', step };
  }
  if (p.min === 0 && p.max === 1) return { scale: 'linear', format: 'percent', unit: '', step };
  return { scale: span ? 'exponential' : 'linear', format: 'number', unit: '', step, origin };
}

const label = (name: string) => name.replace(/([a-z])([A-Z0-9])/g, '$1 $2').toLowerCase();

function knob(id: string, p: ParamSpec, size: string, extra = '', value = p.default, integer?: boolean, text = label(p.name)): string {
  const s = knobStyle(p, integer), inputId = `${id}-${p.name}`;
  const attrs = [
    `class="knob"`, size && `data-size="${size}"`, `data-scale="${s.scale}"`, `data-format="${s.format}"`,
    s.unit && `data-unit="${s.unit}"`, s.exponent && `data-exponent="${s.exponent}"`, s.origin !== undefined && `data-origin="${s.origin}"`,
    `data-default="${p.default}"`, s.step === '1' && p.max - p.min <= 48 && 'data-ticks', extra,
  ].filter(Boolean).join(' ');
  return `<div ${attrs}><input class="knob-input" type="range" id="${inputId}" name="${p.name}" data-param="${p.name}" min="${p.min}" max="${p.max}" step="${s.step}" value="${value}" /><label class="knob-label" for="${inputId}">${esc(text)}</label><output class="knob-value" for="${inputId}">${value}</output></div>`;
}

/** One control per parameter: a knob, a select for an enum, a switch for off|on, buttons for events, a number field
 * for a seed. */
export function controls(card: Card): { rack: string; events: string } {
  const spec = card.processor!.spec, id = card.path.replace('/', '-');
  const shown = spec.params.filter((p) => !HIDDEN[spec.name]?.includes(p.name));
  const size = shown.length > 8 ? 'sm' : '';
  const control = new Map<string, string>(), events: string[] = [], preset = PRESETS[spec.name] ?? {};
  const text = (name: string) => label(shortName(spec.name, name));
  for (const p of shown) {
    const start = preset[p.name] ?? p.default;
    const ev = EVENTS[p.name];
    // an effect's parameters share names with the generators' events (stutter's gate is a length), so an effect gets
    // only the events named for effects
    if (ev && (card.kind !== 'effect' || EFFECT_EVENTS.has(p.name)) && card.kind !== 'meter') {
      for (const e of ev)
        events.push(`<button class="btn" data-variant="secondary" data-size="sm" type="button" data-event="${p.name}" data-value="${e.value}"${e.hold ? ' data-hold' : ''}>${e.label}</button>`);
      continue;
    }
    const inputId = `${id}-${p.name}`;
    const solo = SOLO[spec.name]?.[p.name], soloAttr = solo ? ` data-solo="${solo.join(',')}"` : '';
    if (p.values && p.values.length === 2 && /^(off|standby)$/.test(p.values[0]!)) {
      control.set(p.name, `<div class="dap-switch"><input class="switch" type="checkbox" role="switch" id="${inputId}" data-param="${p.name}"${soloAttr}${start ? ' checked' : ''} /><label for="${inputId}">${esc(text(p.name))}</label></div>`);
    } else if (p.values) {
      const options = p.values.map((v, i) => `<option value="${i}"${i === start ? ' selected' : ''}>${esc(v)}</option>`).join('');
      control.set(p.name, `<div class="dap-field"><label class="label" for="${inputId}">${esc(text(p.name))}</label><select class="select" data-size="sm" id="${inputId}" data-param="${p.name}"${soloAttr}>${options}</select></div>`);
    } else if (NUMBER_FIELDS[spec.name]?.includes(p.name)) {
      // a value typed in, not turned: the interpolator's target spans ±1,000,000
      control.set(p.name, `<div class="dap-field"><label class="label" for="${inputId}">${esc(text(p.name))}</label><input class="input" data-size="sm" type="number" id="${inputId}" data-param="${p.name}" min="${p.min}" max="${p.max}" step="any" value="${start}" /></div>`);
    } else if (p.name === 'seed') {
      control.set(p.name, `<div class="dap-field"><label class="label" for="${inputId}">seed</label><input class="input" data-size="sm" type="number" id="${inputId}" data-param="seed" min="${p.min}" max="${p.max}" step="1" value="${p.default}" /></div>`);
    } else {
      const when = WHEN[spec.name]?.[p.name];
      const beats = BEATS[spec.name]?.includes(p.name)
        ? `<div class="dap-field"><label class="label" for="${inputId}-beats">${esc(text(p.name))} in beats</label><select class="select" data-size="sm" id="${inputId}-beats" data-beats="${p.name}"><option value="">free (seconds)</option>${BEAT_LENGTHS.map(([t, b]) => `<option value="${b}">${t}</option>`).join('')}</select></div>`
        : '';
      control.set(p.name, knob(id, p, size, when ? `data-when="${when[0]}=${when[1]}"` : '', start, INTEGER.has(p.name) || INTEGER_IN[spec.name]?.includes(p.name), text(p.name)) + beats);
    }
  }
  // The controls in their groups (site/layouts.ts): a titled fieldset each, or the bare controls for one untitled group.
  const rack = groups(spec.name, [...control.keys()]).map((g) => g.title
    ? `<fieldset class="dap-group" data-group="${esc(g.title)}"><legend>${esc(g.title)}</legend>${g.params.map((n) => control.get(n)).join('')}</fieldset>`
    : g.params.map((n) => control.get(n)).join(''));
  // sample_source sizes its capacity to the sample it gets; the others show theirs.
  if (spec.capacity && spec.name !== 'sample_source') {
    const c = spec.capacity;
    const buffer = knob(id, { name: c.name, default: c.default, min: 0, max: c.max, unit: 's' }, size, 'data-capacity title="Buffer size, fixed when a run starts"');
    rack.push(rack.some((g) => g.startsWith('<fieldset')) ? `<fieldset class="dap-group"><legend>Buffer</legend>${buffer}</fieldset>` : buffer);
  }
  // The oscillators play a pulsed note pattern by default, a steady tone with this switch off (site/pulse.ts).
  if (OSCILLATORS.has(spec.name))
    events.push(`<div class="dap-switch"><input class="switch" type="checkbox" role="switch" id="${id}-auto" data-auto checked /><label for="${id}-auto">pattern pulsed</label></div>`);
  // Live, these cards play Render's event pattern too, until this switch stops it (site/processor-card.ts).
  if (events.length && PATTERNED.has(spec.name))
    events.push(`<div class="dap-switch"><input class="switch" type="checkbox" role="switch" id="${id}-auto" data-auto checked /><label for="${id}-auto">play the pattern live</label></div>`);
  return { rack: rack.join(''), events: events.join('') };
}

/** An envelope's parameters as its markup holds them. */
const source = (params: object) => `<script type="application/json" class="envelope-source">${JSON.stringify(params)}</script>`;
/** Tabs over a card's groups (site/layouts.ts titles): one group shows at a time, the first at start; the card's other
 * groups stay (site/processor-card.ts, selectGroup). */
const tabs = (label: string, titles: readonly string[]) =>
  `<div class="toggle-group dap-band-select" role="group" aria-label="${label}" data-type="single" data-variant="outline" data-size="sm" data-band-select>${titles.map((t, k) => `<button class="toggle" type="button" aria-pressed="${k === 0}" value="${t}">${t}</button>`).join('')}</div>`;

/** The visual parts of a card beyond its knobs: an envelope, tachos, the band picker, a reference picker. */
function extras(card: Card): string {
  const id = card.path.replace('/', '-');
  const tacho = (key: string, title: string, attrs: string, meter: string, caption = '') =>
    `<div class="tacho" data-size="sm" data-tacho="${key}" ${attrs}><span class="tacho-label">${title}</span><meter class="tacho-meter" ${meter} aria-label="${title}"></meter><output class="tacho-value"></output>${caption ? `<span class="tacho-caption">${caption}</span>` : ''}</div>`;
  const vu = (key: string, title: string) => tacho(key, title, 'data-format="number" data-unit="dB" data-decimals="1" data-ticks="10" data-minor="1" data-rest="-60" data-sweep="90"', 'min="-60" max="3" low="-12" high="-1" optimum="-30" value="-60"', '&nbsp;');
  switch (card.path) {
    case 'modulators/interpolator':
      return `<figure class="dap-curve"><div class="envelope" id="env-${id}" data-kind="adsr" data-size="sm" data-length="1" aria-label="Glide curve"><script type="application/json" class="envelope-source">{"attack":0.5,"decay":0,"sustain":1,"release":0,"attackCurve":0}</script></div><figcaption>One glide from a value to the next: drag the handle left and right for the time, the curve handle up and down for its shape</figcaption></figure>`;
    case 'modulators/envelope':
      return `<div class="envelope" id="env-${id}" data-kind="adsr" data-size="sm" data-length="2" aria-label="Envelope curve"><script type="application/json" class="envelope-source">{"delay":0,"attack":0.0005,"hold":0,"decay":1,"sustain":1,"release":0.09,"attackCurve":0,"decayCurve":0.2,"releaseCurve":0.2}</script></div>`;
    case 'filters/trapezoidal_svf':
      return `<div class="envelope" id="env-${id}" data-kind="filter" data-size="sm" aria-label="Filter response"><script type="application/json" class="envelope-source">{"bands":[{"id":"f","type":"lowpass","frequency":1000,"Q":0}]}</script></div>`;
    case 'effects/equalizer':
      return `<div class="envelope" id="env-${id}" data-kind="filter" data-size="sm" data-measured-response aria-label="Equalizer response"><script type="application/json" class="envelope-source">{"bands":[{"id":"low","label":"Low","type":"lowshelf","frequency":82,"Q":0.5},{"id":"band","label":"Band","type":"peaking","frequency":831,"gain":0,"Q":0.6},{"id":"high","label":"High","type":"highshelf","frequency":2637,"Q":0.5}]}</script></div>${tabs('Band to edit', ['Low', 'Mid', 'High'])}`;
    case 'effects/multiband_compressor':
      return `<div class="dap-dynamics">${COMPRESSOR_BANDS.map(([b, title, range]) => `<figure class="dap-curve"><div class="envelope" id="env-${id}-${b}" data-kind="dynamics" data-size="sm" data-range="60" aria-label="${title} band, upper threshold and ratio"><script type="application/json" class="envelope-source">{"threshold":-28,"ratio":10,"knee":0,"makeup":0,"attack":0.01,"release":0.1}</script></div><figcaption><b>${title} band</b> · <span data-range-text>${range}</span>: output level against input level, the lower threshold and ratio included; drag the upper threshold and ratio, the gain lifts the curve</figcaption></figure>`).join('')}${levelChange(card)}</div>`;
    case 'effects/limiter':
      return `<div class="dap-dynamics"><figure class="dap-curve"><div class="envelope" id="env-${id}" data-kind="dynamics" data-size="sm" data-range="48" aria-label="Limiter curve"><script type="application/json" class="envelope-source">{"threshold":-1,"ratio":100,"knee":0,"makeup":0,"attack":0.005,"release":0.1}</script></div><figcaption>Output level against input level: unchanged below the ceiling, held at it above; drag the ceiling</figcaption></figure>${levelChange(card)}</div>`;
    case 'filters/svf_filter': case 'filters/ladder_filter': case 'filters/diode_filter': case 'filters/dirty_filter':
    case 'filters/sallen_key_filter': case 'filters/phaser_filter': case 'filters/comb_filter':
      return `<figure class="dap-curve"><div class="envelope" id="env-${id}" data-kind="filter" data-size="sm" data-measured-response aria-label="Filter response">${source({ bands: [{ id: 'f', label: 'Cutoff', type: 'lowpass', frequency: 261.6, Q: 10.5, slope: 12 }] })}</div><figcaption>The filter's own response, measured from a quiet impulse, so drive shows only as its tone; drag the handle: left and right for the cutoff, up and down for the resonance</figcaption></figure>`;
    case 'modulators/step_gate':
      return stepsMarkup(16);
    case 'utilities/mixer':
      return `<p class="dap-mode-hint">in1 plays the song, in2 the groove, in3 the voice (its left channel as a mono slot) and in4 a phase trap: the groove with its right channel inverted, whose bass a plain (L + R) / 2 cancels. Switch in4 to stereo and the mode to mono: Render compares the low end below 200 Hz with a plain (L + R) / 2 of the same slots.</p>`;
    case 'producers/arp':
      return `<figure class="dap-curve"><canvas class="dap-shape" data-shape aria-hidden="true"></canvas><figcaption>The first two seconds of the values at the current settings, rendered through the module: one value of the range per step</figcaption></figure>`;
    case 'producers/parameter_producer':
      return `<figure class="dap-curve" data-when="modulationType=0"><canvas class="dap-shape" data-shape aria-hidden="true"></canvas><figcaption>The first two seconds of the values at the current settings, rendered through the module: one value of the range per step</figcaption></figure>${pointsMarkup(Object.fromEntries(card.processor!.spec.params.map((q) => [q.name, q.default])))}`;
    case 'filters/formant_filter':
      return xyMarkup('Vowel position');
    case 'effects/stereo_imager':
      return `<figure class="dap-curve"><canvas class="dap-shape dap-field-view" data-stereo-field aria-hidden="true"></canvas><figcaption>The stereo field while it plays, the input above the output: where the energy sits, each sample at its direction on a polar vectorscope. Mono is a line at C, a hard-panned sound sits at L or R, and beyond them the sound is out of phase; widening spreads it out</figcaption></figure>`;
    case 'effects/volume_shaper':
      return `<figure class="dap-curve"><canvas class="dap-shape" data-shape aria-hidden="true"></canvas><figcaption>Two cycles of the gain at the current settings, rendered through the module from a constant input: the level falls to 1 - depth where the curve is low, and edge softens every step</figcaption></figure>`;
    case 'effects/tape_stop':
      return `<figure class="dap-curve"><canvas class="dap-shape" data-shape aria-hidden="true"></canvas><figcaption>The tape speed through a stop and a start at the current settings, rendered from a constant input, whose level follows the speed: stop time and curve shape the fall, start time the rise</figcaption></figure>`;
    case 'effects/transient_shaper':
      return `<figure class="dap-curve"><canvas class="dap-shape" data-shape aria-hidden="true"></canvas><figcaption>A drum hit's level before (input) and after (output) the shaper at the current settings, peaks per 5 ms from -48 dB: attack lifts or cuts the start, sustain the tail</figcaption></figure>`;
    case 'modulators/synth_lfo': case 'modulators/random_lfo':
      return `<figure class="dap-curve"><canvas class="dap-shape" data-shape aria-hidden="true"></canvas><figcaption>The first two seconds of the output after a note starts, both channels, rendered at the current settings</figcaption></figure>`;
    case 'effects/clipper': case 'effects/adaa_saturate':
      return `<figure class="dap-curve dap-transfer-figure">${transferMarkup('Transfer curve')}<figcaption>Output against input from -1.5 to 1.5, full scale marked, the straight line dashed: the module's curve at its settings, measured from held levels</figcaption></figure>`;
    case 'effects/sidechain_compressor':
      return `<div class="dap-dynamics"><figure class="dap-curve"><div class="envelope" id="env-${id}" data-kind="dynamics" data-size="sm" data-range="60" aria-label="Compressor curve">${source({ threshold: -24, ratio: 4, knee: 6, makeup: 0, attack: 0.002, release: 0.15 })}</div><figcaption>Output level against the detector's level: drag the threshold (up and down sets the knee) and the ratio; makeup lifts the curve</figcaption></figure></div>`;
    case 'effects/dynamic_eq': case 'effects/sidechain_eq':
      return `<figure class="dap-curve"><div class="envelope" id="env-${id}" data-kind="filter" data-size="sm" aria-label="Dynamic EQ band">${source({ bands: [{ id: 'eq', label: 'Static', type: 'peaking', frequency: 1000, gain: 0, Q: 1 }, { id: 'dyn', label: 'Dynamic', type: 'peaking', frequency: 1000, gain: -12, Q: 1 }] })}</div><figcaption>The band at its static gain (solid) and with its whole range applied (dashed), the most the dynamics move it. Drag the static handle for frequency and gain, the dynamic one up or down for the range; the wheel over either sets Q</figcaption></figure>${tabs('Controls to edit', ['Band', 'Dynamics', 'Detector'])}`;
    case 'effects/parametric_eq':
      return `<figure class="dap-curve"><div class="envelope" id="env-${id}" data-kind="filter" data-measured-response aria-label="Equalizer response">${source({ bands: Array.from({ length: 8 }, (_, k) => ({ id: `b${k + 1}`, label: `Band ${k + 1}`, type: 'peaking', frequency: 100 * 2 ** k, gain: 0, Q: 0.7071, on: false })) })}</div><figcaption>The equalizer's own response, measured from an impulse; a handle per band: drag for frequency and gain, the wheel sets Q</figcaption></figure>${tabs('Band to edit', Array.from({ length: 8 }, (_, k) => `Band ${k + 1}`))}`;
    case 'effects/reverb':
      return `<figure class="dap-curve"><div class="envelope" id="env-${id}" data-kind="filter" data-size="sm" aria-label="Reverb filters">${source({ bands: [
        { id: 'preLow', label: 'Low cut', type: 'highpass', frequency: 20, Q: 0, slope: 12 }, { id: 'preHigh', label: 'High cut', type: 'lowpass', frequency: 16000, Q: 0, slope: 12 },
        { id: 'low', label: 'Low damping', type: 'lowshelf', frequency: 20, gain: 0 }, { id: 'high', label: 'High damping', type: 'highshelf', frequency: 6000, gain: -1 }] })}</div><figcaption>The input filter (low and high cut) and the damping shelves, drawn as standard filters: their settings and shapes, not the reverb's response; drag them</figcaption></figure>`;
    case 'effects/gate':
      return levelChange(card);
    case 'utilities/peak_meter':
      return `<div class="dap-tachos">${vu('peakL', 'Peak L')}${vu('peakR', 'Peak R')}</div>`;
    case 'analysis/loudness_meter':
      return `<div class="dap-tachos">${tacho('momentary', 'Momentary', 'data-format="number" data-unit="LUFS" data-decimals="1" data-ticks="10" data-rest="-60" data-sweep="90"', 'min="-60" max="0" low="-23" high="-9" optimum="-16" value="-60"')}${tacho('shortTerm', 'Short-term', 'data-format="number" data-unit="LUFS" data-decimals="1" data-ticks="10" data-rest="-60" data-sweep="90"', 'min="-60" max="0" low="-23" high="-9" optimum="-16" value="-60"')}</div><dl class="dap-stats" data-stats><div><dt>Integrated</dt><dd data-stat="integrated">-</dd></div><div><dt>Range</dt><dd data-stat="range">-</dd></div><div><dt>True peak</dt><dd data-stat="truePeak">-</dd></div><div><dt>Max momentary</dt><dd data-stat="maxMomentary">-</dd></div></dl>`;
    case 'analysis/yin':
      return `<div class="dap-tachos">${tacho('tuner', '-', 'data-format="signed" data-ticks="25" data-minor="4" data-sweep="120"', 'min="-50" max="50" low="-5" high="5" optimum="0" value="0"', 'confidence')}</div>`;
    case 'analysis/sung_notes':
      return `<div class="dap-tachos">${tacho('tuner', '-', 'data-format="signed" data-ticks="25" data-minor="4" data-sweep="120"', 'min="-50" max="50" low="-5" high="5" optimum="0" value="0"', 'last note')}</div>`;
    case 'analysis/tapping':
      return `<div class="dap-tachos">${tacho('bpm', 'Tempo', 'data-format="number" data-unit="BPM" data-ticks="40" data-minor="3" data-sweep="240" data-rest="40"', 'min="40" max="240" value="40"', 'from the taps')}</div>`;
    case 'analysis/tempo_detect':
      return `<div class="dap-tachos">${tacho('bpm', 'Tempo', 'data-format="number" data-unit="BPM" data-decimals="1" data-ticks="40" data-minor="3" data-sweep="240" data-rest="40"', 'min="40" max="240" value="40"', 'of the whole recording')}</div>`;
    case 'analysis/correlation_meter':
      return `<div class="dap-tachos">${tacho('correlation', 'Correlation', 'data-format="signed" data-decimals="2" data-ticks="0.5" data-minor="4" data-sweep="120" data-rest="0"', 'min="-1" max="1" low="0" high="0.5" optimum="1" value="0"', 'left against right')}</div><dl class="dap-stats" data-stats><div><dt>Correlation</dt><dd data-stat="correlation">-</dd></div><div><dt>Balance</dt><dd data-stat="balance">-</dd></div><div><dt>Side over mid</dt><dd data-stat="sideMid">-</dd></div></dl>`;
    case 'filters/linkwitz_riley_filter': {
      // The bands' levels belong to the card, not the module (data-site): with them, Both is a two-band EQ.
      const level = (name: string, text: string) => knob(id, { name, default: 0, min: -24, max: 12, unit: 'dB' }, 'sm', 'data-site', 0, false, text);
      return `<div class="dap-rack"><div class="toggle-group" role="group" aria-label="Band to hear" data-type="single" data-variant="outline" data-size="sm" data-band-picker><button class="toggle" type="button" aria-pressed="false" value="low">Low band</button><button class="toggle" type="button" aria-pressed="true" value="both">Both</button><button class="toggle" type="button" aria-pressed="false" value="high">High band</button></div>${level('lowLevel', 'low band level')}${level('highLevel', 'high band level')}</div><p class="dap-mode-hint">Both sums the bands back: an allpass that sounds like the input, the crossover's point. Pick one band to hear the split at the cutoff, or set the bands' levels to hear it as a two-band EQ.</p>`;
    }
    case 'effects/distortion': {
      // One panel per type (shown while that type is selected), then Vital's filter and mix around the module.
      const curve = `<figure class="dap-curve dap-transfer-figure">${transferMarkup('Distortion transfer curve')}<figcaption>Output against input from -1.5 to 1.5, full scale marked: the type's curve at its drive, measured from held levels (before the filter and the mix)</figcaption></figure>`;
      const panels = MODES.map((m) => `<div class="dap-mode" data-mode="${m.type}"${m.type === 0 ? '' : ' hidden'}><p class="dap-mode-hint"><b>${m.name}</b> · ${esc(m.hint)}</p>${knob(id, m.amount, '', '', m.amount.default)}</div>`).join('');
      const order = `<div class="dap-field"><label class="label" for="${id}-filterOrder">position</label><select class="select" data-size="sm" id="${id}-filterOrder" data-param="filterOrder">${FILTER_ORDERS.map((o, i) => `<option value="${i}">${o}</option>`).join('')}</select></div>`;
      const knobs = (names: readonly string[]) => AROUND.filter((p) => names.includes(p.name)).map((p) => knob(id, p, 'sm', '', p.default)).join('');
      // The filter (svf_filter around the module, site/demos.ts) draws its own measured response under one handle.
      const [cutoff, resonance] = AROUND.map((p) => p.default);
      const view = `<figure class="dap-curve" data-filter-view><div class="envelope" id="env-${id}" data-kind="filter" data-size="sm" data-measured-response aria-label="Filter response">${source({ bands: [{ id: 'f', label: 'Cutoff', type: 'lowpass', frequency: cutoff, Q: resonanceDb(resonance!), slope: 12 }] })}</div><figcaption>The filter's response (svf_filter), measured from a quiet impulse; drag the handle: left and right for the cutoff, up and down for the resonance; blend goes from low pass through band pass to high pass</figcaption></figure>`;
      return `${curve}<div class="dap-modes">${panels}</div><div class="dap-rack dap-around"><fieldset class="dap-group" data-group="Filter"><legend>Filter</legend>${view}${order}${knobs(['cutoff', 'resonance', 'blend'])}</fieldset><fieldset class="dap-group" data-group="Output"><legend>Output</legend>${knobs(['mix', 'output'])}</fieldset></div>`;
    }
    case 'filters/upsampler':
      return `<div class="dap-rack"><div class="dap-field"><label class="label" for="${id}-shaper">distortion to oversample</label><select class="select" data-size="sm" id="${id}-shaper" data-shaper><option value="hard" selected>hard clip, +18 dB</option><option value="sine">sine fold, +18 dB</option></select></div><div class="toggle-group" role="group" aria-label="What to hear" data-type="single" data-variant="outline" data-size="sm" data-ab><button class="toggle" type="button" aria-pressed="false" value="plain">At 48 kHz</button><button class="toggle" type="button" aria-pressed="true" value="oversampled">Oversampled</button></div></div>`;
    case 'utilities/loudness_match':
      return `<div class="dap-rack"><div class="dap-field"><label class="label" for="${id}-chain">processor before the match</label><select class="select" data-size="sm" id="${id}-chain" data-chain><option value="effects/multiband_compressor" selected>multiband compressor</option><option value="effects/adaa_saturate">saturator (adaa_saturate)</option><option value="effects/distortion">distortion</option></select></div><div class="toggle-group" role="group" aria-label="What to hear" data-type="single" data-variant="outline" data-size="sm" data-ab><button class="toggle" type="button" aria-pressed="false" value="dry">Dry</button><button class="toggle" type="button" aria-pressed="false" value="processed">Processed</button><button class="toggle" type="button" aria-pressed="true" value="matched">Processed, matched</button></div></div>`;
  }
  return '';
}

/** The compressor's bands with the frequencies its crossovers give them (src/effects/multiband_compressor.ts). */
const COMPRESSOR_BANDS = [['low', 'Low', 'below 120 Hz'], ['band', 'Mid', '120 Hz to 2.5 kHz'], ['high', 'High', 'above 2.5 kHz']] as const;

/** A level-change tacho for the dynamics processors: output level minus input level. */
function levelChange(card: Card): string {
  if (!/^effects\/(gate|multiband_compressor|limiter)$/.test(card.path)) return '';
  return `<div class="tacho" data-size="sm" data-tacho="change" data-format="signed" data-unit="dB" data-decimals="1" data-ticks="6" data-minor="1" data-sweep="120" data-rest="0"><span class="tacho-label">Level change</span><meter class="tacho-meter" min="-24" max="12" low="-12" high="3" optimum="0" value="0" aria-label="Level change"></meter><output class="tacho-value"></output><span class="tacho-caption">output minus input</span></div>`;
}

/** Cards that analyse what they hear also take the microphone, live and as a recorded take. */
const ANALYZERS = (card: Card) => card.group === 'analysis' || card.path === 'utilities/peak_meter';

/** Cards whose module or tool hears no input: generators, the portamento slope and the legato filter's synth. */
const NO_INPUT: readonly Kind[] = ['generator', 'pitch', 'events', 'value', 'steps', 'mix'];
/** Parameters typed into a number field rather than turned on a knob. */
const NUMBER_FIELDS: Record<string, readonly string[]> = { interpolator: ['value'], arp: ['from', 'to', 'step'], parameter_producer: ['from', 'to', 'step'] };

/** A card's own input picker (requested 2026-12-06: every card with an input has one, and the page none): its
 * recording of CARD_INPUTS first, else the keys; the analyzers also take the microphone. The keyed and follower cards
 * also get a picker for their key, recordings only, since both play at once. One field per picker; they sit in the in
 * screen over the Live and Render buttons (requested 2026-12-07) and move with them (site/card.ts). */
function inputPicker(card: Card): string[] {
  if (NO_INPUT.includes(card.kind)) return [];
  const preferred = CARD_INPUTS[card.path] ?? 'keys', analyzer = ANALYZERS(card), key = KEY_INPUTS[card.path];
  const id = card.path.replace('/', '-');
  const options = [...RECORDING_TITLES, ...(analyzer ? [['mic', 'Microphone']] : [])]
    .map(([v, t]) => `<option value="${v}"${v === preferred ? ' selected' : ''}>${t}</option>`).join('');
  const picker = `<div class="dap-field dap-card-input"><label class="label" for="${id}-input">${INPUT_LABELS[card.path] ?? 'Input'}:</label><select class="select" data-size="sm" id="${id}-input" data-card-input>${options}</select></div>`;
  if (!key) return [picker];
  const keys = RECORDING_TITLES.map(([v, t]) => `<option value="${v}"${v === key.recording ? ' selected' : ''}>${t}</option>`).join('');
  return [picker, `<div class="dap-field dap-card-input"><label class="label" for="${id}-key">${key.label}:</label><select class="select" data-size="sm" id="${id}-key" data-card-key>${keys}</select></div>`];
}

/** Cards that play a module's output get an on/off switch; those with an input also a loudness match against it
 * (site/routing.ts). Meters play their input, the legato and loudness_match cards their own A/B, tools no module. */
const SWITCHED: readonly Kind[] = ['effect', 'keyed', 'generator', 'split', 'modulator', 'follower', 'pitch'];
const MATCHED: readonly Kind[] = ['effect', 'keyed', 'split', 'modulator', 'follower'];

/** A card's screens: what it plays, and before it, for a card with an input, the input (requested 2026-12-06: every
 * spectrum and waveform shows before and after); site/routing.ts draws the input, the card its output. */
function screens(card: Card): string {
  const screen = (tag: string, label: string, attrs = '', center = '') =>
    `<div class="dap-screen"${attrs}><canvas class="dap-canvas" aria-hidden="true"></canvas><span class="dap-screen-label"${attrs ? '' : ' data-screen-label'}>${label}</span>${tag ? `<span class="dap-screen-tag">${tag}</span>` : ''}${center ? `<div class="dap-screen-center">${center}</div>` : ''}</div>`;
  // While nothing plays (requested 2026-12-07): the in screen holds the Live and Render buttons at its centre (site/card.ts
  // moves them there and back), the out screen the hint; a card with one screen holds both, the hint right of the buttons.
  // one row per button, level with it (requested 2026-12-07): what Live and Render do; the input pickers take the rows
  // above the buttons, so the hint leaves as many rows empty
  const pickers = inputPicker(card);
  const hint = `<p class="dap-screen-hint" data-idle-hint>${'<span></span>'.repeat(pickers.length)}<span>…runs live in an AudioWorklet</span><span>…renders the output to a WAV file</span></p>`;
  const slot = `<div class="dap-idle-actions" data-idle-actions>${pickers.join('')}</div>`;
  // a card without an input (a generator, a tool) has one screen, which is neither before nor after
  // the interpolator's in screen shows the value fed in, its out screen the glide (requested 2026-12-07)
  return card.processor && (MATCHED.includes(card.kind) || card.kind === 'value')
    ? `<div class="dap-screens">${screen('before', 'in', ' data-before', slot)}${screen('after', 'idle', '', hint)}</div>`
    : screen('', 'idle', '', slot + hint);
}

/** The row over a card's screens (requested 2026-12-07): the on/off switch at the left, over the in screen, and the
 * gain compensation (the loudness match) at the right, over the out screen. */
function routing(card: Card): string {
  const id = card.path.replace('/', '-');
  const toggle = (key: string, title: string, label: string, checked: boolean) =>
    `<div class="dap-switch" title="${esc(title)}"><input class="switch" type="checkbox" role="switch" id="${id}-${key}" data-${key}${checked ? ' checked' : ''} /><label for="${id}-${key}">${label}</label></div>`;
  const parts = [
    SWITCHED.includes(card.kind) ? toggle('power', 'Off plays the input without the module; the switch crossfades, so it never clicks', 'on', true) : '',
    MATCHED.includes(card.kind) ? toggle('match', 'Plays the module at the input\'s loudness (loudness_match, ITU-R BS.1770), so on/off compares sound, not level; paused while a solo or listen mode plays', 'Gain compensation', true) : '',
  ].join('');
  return parts ? `<div class="dap-routing">${parts}</div>` : '';
}

/** Controls of the analysis tools, which have no spec. */
function toolControls(card: Card): string {
  const id = card.path.replace('/', '-');
  const select = (name: string, title: string, options: [string, string][], selected: string) =>
    `<div class="dap-field"><label class="label" for="${id}-${name}">${title}</label><select class="select" data-size="sm" id="${id}-${name}" data-option="${name}">${options.map(([v, t]) => `<option value="${v}"${v === selected ? ' selected' : ''}>${t}</option>`).join('')}</select></div>`;
  switch (card.kind) {
    case 'fft': return select('size', 'size', ['512', '1024', '2048', '4096', '8192'].map((v) => [v, v]), '2048');
    // fusion and simple chords by default (requested 2026-12-07): base forms, D:7 and D:7add9 read as D:maj.
    // VERIFIED: e2e/docs.ts reads both defaults and the chords of keys.wav with them
    case 'chords': return select('engine', 'engine', [['basic-pitch', 'Basic Pitch'], ['fusion', 'fusion'], ['nnls', 'NNLS'], ['chroma', 'chroma']], 'fusion') +
      `<div class="dap-switch" title="Rank base forms only: a seventh or a ninth chord reads as its triad"><input class="switch" type="checkbox" role="switch" id="${id}-simple" data-option="simple" checked /><label for="${id}-simple">simple chords</label></div>` +
      // below this level a gesture is silence, not a chord (reported 2026-12-07: a microphone's noise was ranked)
      select('level', 'min level', ['-60', '-50', '-40', '-30'].map((v) => [v, `${v} dBFS`]), '-50') +
      `<div class="knob" data-size="sm" data-scale="linear" data-format="time" data-default="2.4"><input class="knob-input" type="range" id="${id}-window" data-option="window" min="0.6" max="4.8" step="0.2" value="2.4" /><label class="knob-label" for="${id}-window">window</label><output class="knob-value" for="${id}-window">2.4 s</output></div>`;
    case 'resampler': return select('rate', 'target rate', ['8000', '11025', '16000', '22050', '32000', '44100', '96000'].map((v) => [v, `${Number(v) / 1000} kHz`]), '11025') +
      select('quality', 'quality', [['high', 'high'], ['fast', 'fast']], 'high');
    case 'key': return select('profile', 'profile', [['edma', 'EDMA (EDM)'], ['bgate', 'BGATE'], ['krumhansl', 'Krumhansl-Kessler'], ['temperley', 'Temperley']], 'edma') +
      select('chroma', 'chroma', [['fusion', 'fusion'], ['nnls', 'NNLS'], ['peak', 'peak']], 'fusion');
    case 'tempo': return select('range', 'range', [['60-200', '60 to 200 BPM'], ['70-140', '70 to 140 BPM'], ['85-175', '85 to 175 BPM']], '60-200') +
      `<div class="knob" data-size="sm" data-scale="linear" data-format="number" data-unit="BPM" data-default="128"><input class="knob-input" type="range" id="${id}-prior" data-option="prior" min="60" max="200" step="1" value="128" /><label class="knob-label" for="${id}-prior">prior</label><output class="knob-value" for="${id}-prior">128 BPM</output></div>`;
    default: return '';
  }
}

const ICON = (name: string) => `<i data-lucide="${name}" aria-hidden="true"></i>`;

/** The line that imports a card's module. */
const importLine = (card: Card) => `import { ${card.symbol} } from 'defuss-audio-processors/${card.path}';`;
/** A card's badge: its channels in and out, or "tool". */
const channels = (card: Card) => { const spec = card.processor?.spec; return spec ? `${spec.inputs ?? 'n'} → ${spec.outputs ?? 'n'} channels` : 'tool'; };

/** One card's HTML: the header with name, channels and the demo buttons at its top right, Render offline before Live
 * as in the browser's cards (requested 2026-12-06), then the screens, controls and footer. Card scripts find the
 * buttons by data-action anywhere in the card, so their place is free. */
export function renderCard(card: Card): string {
  const id = card.path.replace('/', '-');
  const spec = card.processor?.spec, io = channels(card);
  const { rack, events } = spec ? controls(card) : { rack: toolControls(card), events: '' };

  return `<article class="card dap-card" id="${id}" data-path="${card.path}" data-kind="${card.kind}" data-name="${card.name}"${spec ? ` data-inputs="${spec.inputs ?? 2}" data-outputs="${spec.outputs ?? 2}"` : ''}>
<div class="card-header dap-card-head"><div class="dap-card-top"><div class="dap-card-title">${moduleIcon(card, 'dap-module-icon dap-card-icon')}<h3 class="card-title"><a href="#/${card.path}" data-router-link>${card.name}</a></h3><span class="badge" data-variant="outline">${io}</span><span class="dap-live-dot" aria-hidden="true"></span></div><div class="dap-card-actions"><button class="btn" data-variant="outline" data-size="sm" type="button" data-action="offline">${ICON('cpu')} <span>Render offline demo</span></button><button class="btn" data-size="sm" type="button" data-action="live" aria-pressed="false">${ICON('radio')} <span>Live demo</span></button></div></div><p class="card-description">${esc(card.description)}</p><code class="dap-import">${card.importHtml ?? esc(importLine(card))}</code></div>
<div class="card-content dap-card-body">${routing(card)}${screens(card)}${card.path === 'effects/distortion' ? `<div class="dap-rack">${rack}</div>${extras(card)}` : `${extras(card)}${rack ? `<div class="dap-rack">${rack}</div>` : ''}`}${events ? `<div class="dap-events">${events}</div>` : ''}<div class="dap-result" data-result hidden></div></div>
<div class="card-footer dap-card-foot"><a class="btn" data-variant="ghost" data-size="sm" data-action="download" hidden download="${card.name}.wav">${ICON('download')} WAV</a><output class="dap-status" data-status aria-live="polite"></output></div>
</article>`;
}

/** The sections of the page and the index links of the header. */
const sectionIcon = (id: string, cls = 'dap-section-icon', attrs = '') => icon(SECTION_ICONS[id] ?? '', cls, attrs);
/** A module's picture (site/icons.ts), at the size `cls` gives it. */
const moduleIcon = (card: Card, cls: string) => icon(MODULE_ICONS[card.path] ?? '', cls);

/** A module's card in its section's list: name, channels, a Demo button top right (requested 2026-12-06), what it
 * does and its import line, all one link; the button is a span, as a link holds no button. */
function moduleLink(card: Card): string {
  return `<a class="card dap-module-link" href="#/${card.path}" data-router-link>${moduleIcon(card, 'dap-module-icon')}<span class="dap-module-text"><span class="dap-module-head"><span class="dap-card-title"><span class="card-title">${card.name}</span><span class="badge" data-variant="outline">${channels(card)}</span></span><span class="btn dap-demo" data-size="sm" aria-hidden="true">Demo ${ICON('arrow-right')}</span></span><span class="card-description">${esc(card.description)}</span><code class="dap-import">${card.importHtml ?? esc(importLine(card))}</code></span></a>`;
}

/** The module browser under the hero (requested 2026-12-06): the sections as big links, a section as its modules'
 * links, a module as its card. Every view but the first waits in a template, so the page holds the controls of the
 * one card shown, not all of them; site/app.ts swaps the views on the routes #/, #/<section> and #/<section>/<module>. */
export function renderBrowser(cards: Card[]): { browser: string; index: string } {
  const groups = GROUPS.map((g) => ({ ...g, list: cards.filter((c) => c.group === g.id) })).filter((g) => g.list.length);
  // A section card is one link through its See all button, which covers the card; its badges, links themselves, lie
  // above that cover and open their module (requested 2026-12-06). A link inside a link is not valid HTML.
  const home = `<div class="dap-sections">${groups.map((g) => `<div class="card dap-section-card">${sectionIcon(g.id)}<div class="dap-section-text"><div class="dap-section-top"><span class="dap-eyebrow">// ${g.id} · ${g.list.length}</span><a class="btn dap-see-all" data-size="sm" href="#/${g.id}" data-router-link aria-label="See all ${g.title}">See all ${ICON('arrow-right')}</a></div><span class="dap-section-title">${g.title}</span><span class="dap-section-blurb">${esc(g.blurb)}</span><nav class="dap-chips" aria-label="${g.title}">${g.list.map((c) => `<a class="badge" data-variant="secondary" href="#/${c.path}" data-router-link>${c.name}</a>`).join('')}</nav></div></div>`).join('')}</div>`;
  const view = (key: string, title: string, back: string, html: string) => `<template data-view="${key}" data-title="${esc(title)}" data-back="${back}">${html}</template>`;
  const templates = [
    view('', 'Modules', '', home),
    ...groups.map((g) => view(g.id, g.title, '', `<div class="dap-modules">${g.list.map(moduleLink).join('')}</div>`)),
    ...cards.map((c) => view(c.path, c.name, c.group, renderCard(c))),
  ].join('\n');
  // a section's view shows its picture between Back and its title (requested 2026-12-07); site/app.ts unhides it
  const headIcons = groups.map((g) => sectionIcon(g.id, 'dap-section-icon dap-head-icon', `data-head-icon="${g.id}" hidden`)).join('');
  const browser = `<section class="dap-browser" id="modules" aria-labelledby="dap-browser-title"><header class="dap-browser-head"><a class="btn" data-variant="outline" data-size="sm" href="#/" data-router-link data-back hidden>${ICON('arrow-left')} Back</a>${headIcons}<h2 id="dap-browser-title" data-browser-title tabindex="-1">Modules</h2></header><div class="dap-browser-view" data-browser-view>${home}</div>${templates}</section>`;
  const index = GROUPS.map((g) => `<li class="nav-menu-item"><a class="nav-menu-link" href="#/${g.id}" data-router-link>${sectionIcon(g.id, 'dap-section-icon dap-nav-icon')}${g.title}</a></li>`).join('');
  return { browser, index };
}
