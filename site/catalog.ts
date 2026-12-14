/** The docs site's catalog: one card per export of package.json, rendered to static HTML at build time
 * (scripts/build-docs.ts). The page's script reads what it needs back from the cards' data attributes, so the page and
 * the package cannot disagree about a module's parameters. Pure: no file is read here but the module sources, for
 * their doc comments. Static HTML rather than cards rendered in the browser, so the shadcn components enhance them on
 * load like any page. VERIFIED: tests/site/catalog.test.ts checks one card per export, each with Live and Render, and
 * a control for every parameter a card shows. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ParamSpec, Processor } from '../src/index.ts';
import { isInstrument, VOICES } from 'defuss-audio-processors';
import { controls as moduleControls } from 'defuss-audio-processors/ui/controls';
import { Knob } from 'defuss-audio-processors/ui/knob';
import { ModuleView } from 'defuss-audio-processors/ui/module-view';
import { VIEWS, type ViewFile } from 'defuss-audio-processors/ui/views';
import type { PatchModule } from 'defuss-audio-processors/ui/patch/model';
import { html } from './ssr.ts';
import { highlighter } from './highlight.ts';
import { icon, MODULE_ICONS, SECTION_ICONS } from './icons.ts';
import { DEMO_BEAT, DEMO_MIDI, DEMO_SOURCES } from './rig/midi-demo.ts';

/** How a card plays its module. Processors are typed by their I/O; tools have a kind of their own. */
export type Kind =
  | 'effect' | 'keyed' | 'generator' | 'modulator' | 'follower' | 'pitch' | 'events' | 'meter' | 'split' | 'match' | 'value' | 'steps' | 'mix'
  | 'fft' | 'tapping' | 'chords' | 'basic_pitch' | 'sung_notes' | 'resampler' | 'key' | 'tempo' | 'recorder' | 'midi-recorder'
  | 'midi-transformer';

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
  /** Where the import line imports from, when it is not `path` (a recorder's view file). */
  importPath?: string;
}

export const GROUPS = [
  { id: 'effects', title: 'Effects', blurb: 'Saturation, dynamics, EQ, modulation, stereo, pitch, delays, space and stutter.' },
  { id: 'filters', title: 'Filters', blurb: 'Filter models, crossovers and the resampling stages.' },
  { id: 'modulators', title: 'Modulators', blurb: 'Envelopes, LFOs, a trance gate, an envelope follower, an interpolator for automation and a MIDI transformer. Most shape the gain of the input here, so you hear them; the interpolator plays its value as a note.' },
  { id: 'producers', title: 'Producers', blurb: 'Sources: noise, a sample player, and band-limited sine, saw, triangle and square oscillators, each playable from MIDI.' },
  { id: 'utilities', title: 'Utilities', blurb: 'Meters, loudness matching, glide and voice logic, resampling.' },
  { id: 'analysis', title: 'Analysis', blurb: 'FFT, pitch, loudness, stereo correlation, taps, notes, chords, key and tempo, in Wasm.' },
  { id: 'recorders', title: 'Recorders', blurb: 'A sample recorder and a MIDI recorder for looping: overdub, loop regions, reverse, a movable start, WAV and MIDI files in and out.' },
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
  envelope_follower: 'follower', sidechain_compressor: 'keyed', sidechain_gate: 'keyed', sidechain_eq: 'keyed', vocoder: 'keyed',
  portamento_slope: 'pitch', legato_filter: 'events', interpolator: 'value',
  // values for a parameter, heard as notes like the interpolator's (requested 2026-12-07)
  arp: 'steps', parameter_producer: 'steps',
  // eight slots its card fills with recordings of its own (site/processor-card.ts, MIX_SLOTS)
  mixer: 'mix',
  peak_meter: 'meter', loudness_meter: 'meter', yin: 'meter', correlation_meter: 'meter',
  linkwitz_riley_filter: 'split', loudness_match: 'match',
};

/** Cards that start on a recording of their own, each with its own input picker: time effects and the gate need short
 * sounds with silence between, which the dense page recordings lack; the drum effects and the tempo detector need a
 * beat; the keyed cards hear the keys under their key. VERIFIED: e2e/docs.ts measures the gate's preset closing on the
 * plucks (28% of the sounding 20 ms blocks, 2026-12-05). */
const CARD_INPUTS: Record<string, string> = {
  'effects/delay': 'plucks', 'effects/delay_line': 'plucks', 'effects/gate': 'plucks', 'effects/reverb': 'plucks', 'effects/defuss_reverb': 'plucks',
  'effects/transient_shaper': 'groove', 'effects/clipper': 'groove', 'effects/dynamic_eq': 'groove', 'effects/tape_stop': 'groove', 'effects/stutter': 'groove',
  'effects/sidechain_compressor': 'keys', 'effects/sidechain_gate': 'keys', 'effects/vocoder': 'keys', 'modulators/envelope_follower': 'keys', 'effects/pitch_shifter': 'voice', 'effects/exciter': 'voice',
  'analysis/key_detect': 'keys', 'analysis/tempo_detect': 'groove',
  // its mid (the voice) and side (the keys' width) differ, so its mid and side outputs sound different
  'effects/stereo_imager': 'song',
};
/** The second recording of the keyed and follower cards, with its label: the sidechain compressor and the envelope
 * follower duck the keys on the groove's hits, the vocoder makes the keys speak with the voice. */
const KEY_INPUTS: Record<string, { label: string; recording: string }> = {
  'effects/sidechain_compressor': { label: 'Key', recording: 'groove' },
  // the groove's hits open the keys: a trance gate
  'effects/sidechain_gate': { label: 'Key', recording: 'groove' },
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
    if (key === '.' || key === './worklet' || key.startsWith('./ui/')) continue; // the views are no cards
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
  for (const r of RECORDERS) cards.push({ group: 'recorders', name: r.path.split('/')[1]!, path: r.path, symbol: 'recorder', kind: r.kind, description: RECORDER_TEXT[r.path]!, importPath: `ui/${r.path}` });
  // the transformer's core is the package root's
  for (const t of TRANSFORMERS) cards.push({ group: 'modulators', name: t.path.split('/')[1]!, path: t.path, symbol: 'MidiTransformer', kind: t.kind, description: TRANSFORMER_TEXT, importPath: '' });
  const highlight = await highlighter();
  for (const card of cards) card.importHtml = highlight(importLine(card));
  // the cards render their modules' views (src/ui/views.ts)
  await loadViews();
  const order = GROUPS.map((g) => g.id as string);
  return cards.sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group) || a.name.localeCompare(b.name));
}

/** A card's rack and events as markup (src/ui/controls.tsx), for the tests that read them. */
export function controls(card: Card): { rack: string; events: string } {
  const { rack, events } = moduleControls({ spec: card.processor!.spec, id: card.path.replace('/', '-'), kind: card.kind });
  return { rack: rack.map(html).join(''), events: events.map(html).join('') };
}

/** A knob's markup for the figures still built as strings here (src/ui/knob.tsx). */
const knob = (id: string, param: ParamSpec, size: string, extra = '', value = param.default, integer?: boolean, text?: string) =>
  html(Knob({ id, param, size, attrs: extra ? { [extra]: true } : {}, value, integer, text }));


/** Every view file (src/ui/views.ts), loaded once for the build's server rendering. */
const viewFiles = new Map<string, ViewFile>();
export async function loadViews(): Promise<void> {
  await Promise.all(Object.entries(VIEWS).map(async ([path, load]) => { viewFiles.set(path, await load()); }));
}

/** A card's figures: its module's view figures, else the card's own demo controls (cardExtras). */
function figures(card: Card): JSX.Element | JSX.Element[] | string | null {
  const Figures = viewFiles.get(card.path)?.Figures;
  return Figures ? Figures({ id: card.path.replace('/', '-') }) : cardExtras(card);
}

/** What a card plays around its module, the card's and not the module's (its host's own controls, data-site and the
 * demo pickers): the mixer's slots' recordings, the crossover's band picker and levels, and the A/B of the
 * oversampling and loudness match demos (site/demos.ts). */
function cardExtras(card: Card): string {
  const id = card.path.replace('/', '-');
  switch (card.path) {
    case 'utilities/mixer':
      return `<p class="dap-mode-hint">in1 plays the song, in2 the groove, in3 the voice (its left channel as a mono slot) and in4 a phase trap: the groove with its right channel inverted, whose bass a plain (L + R) / 2 cancels. Switch in4 to stereo and the mode to mono: Render compares the low end below 200 Hz with a plain (L + R) / 2 of the same slots.</p>`;
    case 'filters/linkwitz_riley_filter': {
      // The bands' levels belong to the card, not the module (data-site): with them, Both is a two-band EQ.
      const level = (name: string, text: string) => knob(id, { name, default: 0, min: -24, max: 12, unit: 'dB' }, 'sm', 'data-site', 0, false, text);
      return `<div class="dap-rack"><div class="toggle-group" role="group" aria-label="Band to hear" data-type="single" data-variant="outline" data-size="sm" data-band-picker><button class="toggle" type="button" aria-pressed="false" value="low">Low band</button><button class="toggle" type="button" aria-pressed="true" value="both">Both</button><button class="toggle" type="button" aria-pressed="false" value="high">High band</button></div>${level('lowLevel', 'low band level')}${level('highLevel', 'high band level')}</div><p class="dap-mode-hint">Both sums the bands back: an allpass that sounds like the input, the crossover's point. Pick one band to hear the split at the cutoff, or set the bands' levels to hear it as a two-band EQ.</p>`;
    }
    case 'filters/upsampler':
      return `<div class="dap-rack"><div class="dap-field"><label class="label" for="${id}-shaper">distortion to oversample</label><select class="select" data-size="sm" id="${id}-shaper" data-shaper><option value="hard" selected>hard clip, +18 dB</option><option value="sine">sine fold, +18 dB</option></select></div><div class="toggle-group" role="group" aria-label="What to hear" data-type="single" data-variant="outline" data-size="sm" data-ab><button class="toggle" type="button" aria-pressed="false" value="plain">At 48 kHz</button><button class="toggle" type="button" aria-pressed="true" value="oversampled">Oversampled</button></div></div>`;
    case 'utilities/loudness_match':
      return `<div class="dap-rack"><div class="dap-field"><label class="label" for="${id}-chain">processor before the match</label><select class="select" data-size="sm" id="${id}-chain" data-chain><option value="effects/multiband_compressor" selected>multiband compressor</option><option value="effects/adaa_saturate">saturator (adaa_saturate)</option><option value="effects/distortion">distortion</option></select></div><div class="toggle-group" role="group" aria-label="What to hear" data-type="single" data-variant="outline" data-size="sm" data-ab><button class="toggle" type="button" aria-pressed="false" value="dry">Dry</button><button class="toggle" type="button" aria-pressed="false" value="processed">Processed</button><button class="toggle" type="button" aria-pressed="true" value="matched">Processed, matched</button></div></div>`;
  }
  return '';
}


/** Cards that analyse what they hear also take the microphone, live and as a recorded take. */
const ANALYZERS = (card: Card) => card.group === 'analysis' || card.path === 'utilities/peak_meter';

/** Cards whose module or tool hears no input: generators, the portamento slope and the legato filter's synth. */
const NO_INPUT: readonly Kind[] = ['generator', 'pitch', 'events', 'value', 'steps', 'mix'];

/** A card's own input picker (requested 2026-12-06: every card with an input has one, and the page none): its
 * recording of CARD_INPUTS first, else the keys; the analyzers also take the microphone. The keyed and follower cards
 * also get a picker for their key, recordings only, since both play at once. One field per picker; they sit in the in
 * screen over the Live and Render buttons (requested 2026-12-07) and move with them (site/card.ts). */
function inputPicker(card: Card): string[] {
  return [...audioPicker(card), ...midiPicker(card)];
}

/** The MIDI source a card's picker starts on: the drum machines play the demo beat, the instruments and the LM-1 the demo
 * phrase, the rest nothing until one is chosen. */
const CARD_MIDI: Readonly<Record<string, string>> = {
  'producers/dm909': DEMO_BEAT, 'producers/dm808': DEMO_BEAT,
  'producers/jl8000': DEMO_MIDI, 'producers/la303': DEMO_MIDI, 'producers/ls101': DEMO_MIDI, 'producers/vaccine_b': DEMO_MIDI, 'producers/lm1': DEMO_MIDI,
};

/** A MIDI input for the cards of the modules MIDI plays (plans/2026-12-09_22-58_midi-producers-transformer.md R1, D4)
 * and of those with a MIDI map of their own (ProcessorSpec.midi: defuss_reverb, whose freeze the demo phrase's sustain
 * pedal and C4 hold; the drum machines, which the demo beat plays), and of the instruments, which take MIDI as bytes
 * (src/instrument.ts): the card's own pattern (or the steady tone) by default, the demo sources, and the devices once
 * the select is used (site/midi-select.ts), which asks for MIDI access. */
function midiPicker(card: Card): string[] {
  if (!card.processor || !(VOICES[card.processor.spec.name] || card.processor.spec.midi || isInstrument(card.processor))) return [];
  const id = card.path.replace('/', '-'), start = CARD_MIDI[card.path] ?? 'none';
  const options = [{ value: 'none', label: 'None' }, ...DEMO_SOURCES].map((o) => `<option value="${o.value}"${o.value === start ? ' selected' : ''}>${o.label}</option>`).join('');
  return [`<div class="dap-field dap-card-input"><label class="label" for="${id}-midi-in">MIDI in:</label><select class="select" data-size="sm" id="${id}-midi-in" data-card-midi-in>${options}</select></div>`];
}

function audioPicker(card: Card): string[] {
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


const ICON = (name: string) => `<i data-lucide="${name}" aria-hidden="true"></i>`;

/** The line that imports a card's module. */
const importLine = (card: Card) => `import { ${card.symbol} } from 'defuss-audio-processors${card.importPath === '' ? '' : `/${card.importPath ?? card.path}`}';`;
/** A card's badge: its channels in and out, or "tool". */
const channels = (card: Card) => {
  const spec = card.processor?.spec;
  return spec ? `${spec.inputs ?? 'n'} → ${spec.outputs ?? 'n'} channels` : card.kind === 'recorder' ? '2 → 2 channels' : card.kind === 'midi-recorder' || card.kind === 'midi-transformer' ? 'MIDI → MIDI' : 'tool';
};

/** One card's HTML: the header with name, channels and the demo buttons at its top right, Render offline before Live
 * as in the browser's cards (requested 2026-12-06), then the screens, controls and footer. Card scripts find the
 * buttons by data-action anywhere in the card, so their place is free. */
/** Words a module's name spells in capitals. */
const ACRONYMS = new Set(['svf', 'dc', 'eq', 'fir', 'iir', 'lfo', 'adaa', 'fft', 'yin']);
/** Names the rig shows instead of the module's (the request's words). */
const RIG_LABELS: Record<string, string> = { 'effects/adaa_saturate': 'Saturator', 'modulators/synth_lfo': 'LFO', 'modulators/random_lfo': 'Random LFO', 'analysis/basic_pitch': 'Basic Pitch' };
/** Modules whose card plays glue around them (site/demos.ts), so the module alone is not what its card shows. */
const RIG_SKIP = new Set(['effects/distortion', 'filters/upsampler']);
/** The modulators that run on their own (no notes or triggers needed): the LFOs, the step gate and the envelope
 * follower, the sources of the rig's parameter cables (requested 2026-12-09). */
const RIG_MODULATORS = new Set(['modulators/synth_lfo', 'modulators/random_lfo', 'modulators/step_gate', 'modulators/envelope_follower']);

/** The analyzers (requested 2026-12-09): the meters, which run in the AudioWorklet, and the analysis tools, which run
 * on the main thread; the resampler is a tool too, but it makes audio, not a reading. */
const RIG_ANALYZERS: Partial<Record<Kind, PatchModule['kind']>> = { meter: 'meter', fft: 'analyzer', tapping: 'analyzer', chords: 'analyzer', basic_pitch: 'analyzer', sung_notes: 'analyzer', key: 'analyzer', tempo: 'analyzer' };

/** What the recorders' cards say they do. */
const RECORDER_TEXT: Record<string, string> = {
  'recorders/sample_recorder': 'Records its input into a stereo take kept in the page, and plays it on its output: overdub from the playhead, play once or loop, a loop region dragged on the timeline, reverse, a start position a cable can move, WAV files in and out.',
  'recorders/midi_recorder': 'Records every MIDI message as it arrives (notes, controllers, pitch bend, SysEx) and plays them back unchanged on its MIDI output: overdub, loop, a loop region, reverse, a movable start, a piano roll, MIDI files in and out.',
};

/** What the MIDI transformer's card says it does. */
const TRANSFORMER_TEXT = "Transforms MIDI as it passes: Can't Go Wrong moves each note into a key and scale, Note Repeater plays each note again a delay apart, Microtuner detunes each pitch class in cents, Humanizer varies timing, velocity and pitch at random or as cables move its knobs.";

/** The MIDI transformer (plans/2026-12-09_22-58_midi-producers-transformer.md): a modulator of the patch library that
 * runs on the main thread. */
export const TRANSFORMERS: readonly { path: string; label: string; kind: 'midi-transformer' }[] = [
  { path: 'modulators/midi_transformer', label: 'MIDI transformer', kind: 'midi-transformer' },
];

/** The modules MIDI plays in the rig (plans/2026-12-09_22-58_midi-producers-transformer.md D4): the producers, and the
 * modulators a note starts. */
const RIG_MIDI: Readonly<Record<string, 'producer' | 'triggered' | 'sequencer' | 'midi-effect'>> = {
  'producers/sine': 'producer', 'producers/saw': 'producer', 'producers/triangle': 'producer', 'producers/square': 'producer',
  'producers/noise': 'producer', 'producers/sample_source': 'producer',
  'producers/arp': 'sequencer', 'producers/parameter_producer': 'triggered', 'modulators/trigger_random': 'triggered', 'modulators/envelope': 'triggered',
  // an effect with its own MIDI map (ProcessorSpec.midi): program changes and controllers
  'effects/defuss_reverb': 'midi-effect',
  // the drum machines: General MIDI drum notes strike their instruments (their ProcessorSpec.midi)
  'producers/dm909': 'producer', 'producers/dm808': 'producer',
  // the defuss-va-synth instruments: every MIDI message plays them (src/instrument.ts)
  'producers/jl8000': 'producer', 'producers/la303': 'producer', 'producers/ls101': 'producer', 'producers/vaccine_b': 'producer',
  // the LM-1: note messages write its notes (its ProcessorSpec.midi)
  'producers/lm1': 'producer',
};

/** The recorders (plans/2026-12-09_17-05_recorders.md): modules of the patch library that run on the main thread. */
export const RECORDERS: readonly { path: string; label: string; kind: 'recorder' | 'midi-recorder' }[] = [
  { path: 'recorders/sample_recorder', label: 'Sample recorder', kind: 'recorder' },
  { path: 'recorders/midi_recorder', label: 'MIDI recorder', kind: 'midi-recorder' },
];

/** The modules the hero's rig offers (src/ui/patch/model.ts PatchModule): the audio effects and filters, the keyed
 * effects with their key input, the mixer, the free-running modulators, the analyzers, the recorders, the producers
 * and the modulators MIDI plays, and the MIDI transformer. */
export function rigModules(cards: readonly Card[]): PatchModule[] {
  return [
    ...rigCards(cards),
    ...RECORDERS.map((r) => ({ ...r, group: 'Recorders', icon: icon(MODULE_ICONS[r.path] ?? '', 'dap-rig-icon') })),
    ...TRANSFORMERS.map((t) => ({ ...t, group: 'Modulators', icon: icon(MODULE_ICONS[t.path] ?? '', 'dap-rig-icon') })),
  ];
}

function rigCards(cards: readonly Card[]): PatchModule[] {
  return cards.filter((c) => ((c.kind === 'effect' || c.kind === 'keyed' || c.kind === 'mix') && !RIG_SKIP.has(c.path)) || RIG_MODULATORS.has(c.path) || RIG_ANALYZERS[c.kind] || RIG_MIDI[c.path]).map((c) => ({
    path: c.path,
    label: RIG_LABELS[c.path] ?? c.name.split('_').map((w, k) => (ACRONYMS.has(w) ? w.toUpperCase() : k ? w : w[0]!.toUpperCase() + w.slice(1))).join(' '),
    group: GROUPS.find((g) => g.id === c.group)!.title,
    kind: RIG_MIDI[c.path] ?? RIG_ANALYZERS[c.kind] ?? c.kind as PatchModule['kind'],
    icon: icon(MODULE_ICONS[c.path] ?? '', 'dap-rig-icon'),
  }));
}

/** A recorder's card, and the MIDI transformer's: its picture, name and Live demo button with the input (and for MIDI
 * the output) to play it on, then the module's own view (src/ui/recorders, src/ui/modulators/midi_transformer.tsx); it
 * has no offline render, it plays live. */
function renderRecorderCard(card: Card): string {
  const id = card.path.replace('/', '-'), file = viewFiles.get(card.path)!, midi = card.kind !== 'recorder';
  const select = (key: string, label: string, options: [string, string][]) => `<div class="dap-field dap-card-input"><label class="label" for="${id}-${key}">${label}:</label><select class="select" data-size="sm" id="${id}-${key}" data-card-${key}>${options.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select></div>`;
  const pickers = midi ? select('midi-in', 'MIDI in', DEMO_SOURCES.map((o): [string, string] => [o.value, o.label])) + select('midi-out', 'MIDI out', [['none', 'No MIDI output']])
    : select('input', 'Input', [...RECORDING_TITLES, ['mic', 'Microphone']]);
  return `<article class="card dap-card ${card.kind === 'midi-transformer' ? 'dap-transformer-card' : 'dap-recorder-card'}" id="${id}" data-path="${card.path}" data-kind="${card.kind}" data-name="${card.name}">
<div class="card-header dap-card-head"><div class="dap-card-top"><div class="dap-card-title">${moduleIcon(card, 'dap-module-icon dap-card-icon')}<h3 class="card-title"><a href="#/${card.path}" data-router-link>${card.name}</a></h3><span class="badge" data-variant="outline">${channels(card)}</span><span class="dap-live-dot" aria-hidden="true"></span></div><div class="dap-card-actions">${pickers}<button class="btn" data-size="sm" type="button" data-action="live" aria-pressed="false">${ICON('radio')} <span>Live demo</span></button></div></div><p class="card-description">${esc(card.description)}</p><code class="dap-import">${card.importHtml ?? esc(importLine(card))}</code></div>
${html(ModuleView({ spec: file.spec, id, kind: card.kind, extras: file.Figures?.({ id }), screens: false }))}
<div class="card-footer dap-card-foot">${midi ? '<output class="dap-rig-midi-activity" data-midi-activity="0">Nothing sent yet</output>' : ''}<output class="dap-status" data-status aria-live="polite"></output></div>
</article>`;
}

export function renderCard(card: Card): string {
  if (card.kind === 'recorder' || card.kind === 'midi-recorder' || card.kind === 'midi-transformer') return renderRecorderCard(card);
  const id = card.path.replace('/', '-');
  const spec = card.processor?.spec, io = channels(card);

  return `<article class="card dap-card" id="${id}" data-path="${card.path}" data-kind="${card.kind}" data-name="${card.name}"${spec ? ` data-inputs="${spec.inputs ?? 2}" data-outputs="${spec.outputs ?? 2}"` : ''}>
<div class="card-header dap-card-head"><div class="dap-card-top"><div class="dap-card-title">${moduleIcon(card, 'dap-module-icon dap-card-icon')}<h3 class="card-title"><a href="#/${card.path}" data-router-link>${card.name}</a></h3><span class="badge" data-variant="outline">${io}</span><span class="dap-live-dot" aria-hidden="true"></span></div><div class="dap-card-actions"><button class="btn" data-variant="outline" data-size="sm" type="button" data-action="offline">${ICON('cpu')} <span>Render offline demo</span></button><button class="btn" data-size="sm" type="button" data-action="live" aria-pressed="false">${ICON('radio')} <span>Live demo</span></button></div></div><p class="card-description">${esc(card.description)}</p><code class="dap-import">${card.importHtml ?? esc(importLine(card))}</code></div>
${html(ModuleView({
  spec, id, kind: card.kind, power: SWITCHED.includes(card.kind), match: MATCHED.includes(card.kind),
  // a card without an input (a generator, a tool) has one screen; the interpolator's in screen shows the value fed in
  pair: !!spec && (MATCHED.includes(card.kind) || card.kind === 'value'), idle: { pickers: inputPicker(card) },
  extras: figures(card), extrasLast: card.path === 'effects/distortion', rack: spec ? undefined : viewFiles.get(card.path)?.Controls?.({ id }) ?? '',
}))}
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
  const home = `<div class="dap-sections">${groups.map((g) => `<div class="card dap-section-card">${sectionIcon(g.id)}<div class="dap-section-text"><div class="dap-section-top"><span class="dap-eyebrow">// ${g.id}, ${g.list.length}</span><a class="btn dap-see-all" data-size="sm" href="#/${g.id}" data-router-link aria-label="See all ${g.title}">See all ${ICON('arrow-right')}</a></div><span class="dap-section-title">${g.title}</span><span class="dap-section-blurb">${esc(g.blurb)}</span><nav class="dap-chips" aria-label="${g.title}">${g.list.map((c) => `<a class="badge" data-variant="secondary" href="#/${c.path}" data-router-link>${c.name}</a>`).join('')}</nav></div></div>`).join('')}</div>`;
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
