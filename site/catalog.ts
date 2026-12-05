/** The docs site's catalog: one card per export of package.json, rendered to static HTML at build time
 * (scripts/build-docs.ts). The page's script reads what it needs back from the cards' data attributes, so the page and
 * the package cannot disagree about a module's parameters. Pure: no file is read here but the module sources, for
 * their doc comments. Static HTML rather than cards rendered in the browser, so the shadcn components enhance them on
 * load like any page. VERIFIED: tests/site/catalog.test.ts checks one card per export, each with Live and Render, and
 * a control for every parameter a card shows. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ParamSpec, Processor } from '../src/index.ts';
import { AROUND, FILTER_ORDERS, MODES } from './distortion-modes.ts';

/** How a card plays its module. Processors are typed by their I/O; tools have a kind of their own. */
export type Kind =
  | 'effect' | 'generator' | 'modulator' | 'pitch' | 'events' | 'meter' | 'split' | 'match'
  | 'fft' | 'tapping' | 'chords' | 'basic_pitch' | 'sung_notes' | 'resampler';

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
}

export const GROUPS = [
  { id: 'effects', title: 'Effects', blurb: 'Saturation, modulation, delays, dynamics and space.' },
  { id: 'filters', title: 'Filters', blurb: 'Filter models, crossovers and the resampling stages.' },
  { id: 'modulators', title: 'Modulators', blurb: 'Envelopes and LFOs. Their output is the gain of the input here, so you hear them.' },
  { id: 'producers', title: 'Producers', blurb: 'Sources: noise and a sample player that plays the selected input.' },
  { id: 'utilities', title: 'Utilities', blurb: 'Meters, loudness matching, glide and voice logic, resampling.' },
  { id: 'analysis', title: 'Analysis', blurb: 'FFT, pitch, loudness, taps, notes and chords, in Wasm.' },
] as const;

const TOOLS: Record<string, { kind: Kind; symbol: string }> = {
  'analysis/fft': { kind: 'fft', symbol: 'create' },
  'analysis/tapping': { kind: 'tapping', symbol: 'TapDetector' },
  'analysis/chords': { kind: 'chords', symbol: 'rankAudio' },
  'analysis/basic_pitch': { kind: 'basic_pitch', symbol: 'noteActivations' },
  'analysis/sung_notes': { kind: 'sung_notes', symbol: 'SungNotes' },
  'utilities/resampler': { kind: 'resampler', symbol: 'resample' },
};

/** Processors whose output is not audio, by name. */
const KINDS: Record<string, Kind> = {
  envelope: 'modulator', synth_lfo: 'modulator', random_lfo: 'modulator', trigger_random: 'modulator',
  portamento_slope: 'pitch', legato_filter: 'events',
  peak_meter: 'meter', loudness_meter: 'meter', yin: 'meter',
  linkwitz_riley_filter: 'split', loudness_match: 'match',
};

/** Parameters a card does not show: synth_lfo's custom shape is drawn by customShape events, not knobs. */
const HIDDEN: Record<string, readonly string[]> = {
  synth_lfo: ['customPoints', 'customIndex', 'customX', 'customY', 'customPower', 'customSmooth'],
  // its card plays a melody that sends the triggers (site/demos.ts)
  legato_filter: ['trigger'],
  // its card shows one knob per type instead, each in that type's unit (site/distortion-modes.ts)
  distortion: ['drive'],
};

/** Parameters that are events, not settings: a button sends them. */
const EVENTS: Record<string, { label: string; value: number; hold?: boolean }[]> = {
  gate: [{ label: 'Gate', value: 1, hold: true }],
  noteOn: [{ label: 'Note on', value: 1 }],
  kill: [{ label: 'Kill', value: 1 }],
  trigger: [{ label: 'Note on', value: 2 }, { label: 'Note off', value: 5 }],
};

/** Starting values that make a module audible on the example recordings; the knobs reset (double click) to the
 * spec's defaults. */
const PRESETS: Record<string, Record<string, number>> = {
  adaa_saturate: { drive: 6 }, distortion: { drive: 12 }, limiter: { ceiling: -9 }, gate: { threshold: -24, hysteresis: 3, hold: 0.01, release: 0.05 },
  reverb: { wet: 0.35, decay: 2.5 }, plate: { decay: 2.5 }, decimator: { oversampling: 2 }, upsampler: { oversampling: 2 },
  svf_filter: { cutoff: 800, resonance: 0.6 }, ladder_filter: { cutoff: 800, resonance: 0.6 }, sallen_key_filter: { cutoff: 800, resonance: 0.6 },
  dirty_filter: { cutoff: 800, resonance: 0.6 }, diode_filter: { cutoff: 800, resonance: 0.6 }, onepole_filter: { cutoff: 500 },
  trapezoidal_svf: { cutoff: 800, q: 2 }, equalizer: { lowGain: 6, bandGain: 6, highGain: 4 },
  envelope: { attack: 0.02, decay: 0.4, sustain: 0.4, release: 0.5 }, random_lfo: { sync: 0, frequency: 8 }, portamento_slope: { time: 0.3, notesHeld: 2, target: 67 },
  noise: { level: -24 },
};

/** Whole-number parameters (voice counts, MIDI notes, seeds). */
/** Parameters a module reads for one value of another only: the card shows their control while that value is set. */
const WHEN: Record<string, Record<string, [string, number]>> = { noise: { density: ['color', 5] } };

const INTEGER = new Set(['voices', 'seed', 'note', 'target', 'source', 'notesHeld', 'bpm', 'bits']);

/** Cards that start on another recording than the page's: time effects and the gate need short sounds with silence
 * between, which the dense page recordings lack. Each such card has its own input picker. VERIFIED: e2e/docs.ts
 * measures the gate's preset closing on the plucks (28% of the sounding 20 ms blocks, 2026-12-05). */
const CARD_INPUTS: Record<string, string> = {
  'effects/delay': 'plucks', 'effects/delay_line': 'plucks', 'effects/gate': 'plucks', 'effects/reverb': 'plucks', 'effects/plate': 'plucks',
};
export const RECORDING_TITLES: [string, string][] = [['keys', 'Keys'], ['groove', 'Groove'], ['voice', 'Voice'], ['plucks', 'Plucks']];

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The first sentences of the doc comment before `marker` in `file` (the module's first doc comment without one),
 * without evidence notes, at most about 260 characters. */
export function describe(file: string, marker?: string): string {
  const text = readFileSync(file, 'utf8');
  const end = marker ? text.indexOf(marker) : -1;
  const comments = [...text.slice(0, end < 0 ? undefined : end).matchAll(/\/\*\*([\s\S]*?)\*\//g)];
  const body = (marker && end >= 0 ? comments.at(-1) : comments[0])?.[1] ?? '';
  const flat = body.replace(/^\s*\* ?/gm, '').replace(/\s+/g, ' ').trim();
  // The page names the modules' origin once, in the footer; descriptions say what a module does (requested
  // 2026-12-05): "Vital's chorus" reads "Chorus", "with Vital's pass blend" reads "with the pass blend".
  const sentences = flat.split(/(?<=\.)\s+(?=[A-Z`(])/).filter((s) => !/^(VERIFIED|HYPOTHESIS|UNKNOWN)\b/.test(s))
    .map((s) => s.replace(/^Vital's ("?)(\w)/, (_, q: string, c: string) => q + c.toUpperCase()).replace(/\bVital's /g, 'the '));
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
    cards.push({ group, name, path, symbol, kind, processor, description: describe(file, `export const ${symbol} =`) });
  }
  const order = GROUPS.map((g) => g.id as string);
  return cards.sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group) || a.name.localeCompare(b.name));
}

/** The knob attributes for a parameter: its scale and readout from its unit and range. */
export function knobStyle(p: ParamSpec): { scale: string; format: string; unit: string; exponent?: number; step: string; origin?: number } {
  const integer = INTEGER.has(p.name), step = integer ? '1' : 'any';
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

function knob(id: string, p: ParamSpec, size: string, extra = '', value = p.default): string {
  const s = knobStyle(p), inputId = `${id}-${p.name}`;
  const attrs = [
    `class="knob"`, size && `data-size="${size}"`, `data-scale="${s.scale}"`, `data-format="${s.format}"`,
    s.unit && `data-unit="${s.unit}"`, s.exponent && `data-exponent="${s.exponent}"`, s.origin !== undefined && `data-origin="${s.origin}"`,
    `data-default="${p.default}"`, s.step === '1' && p.max - p.min <= 48 && 'data-ticks', extra,
  ].filter(Boolean).join(' ');
  return `<div ${attrs}><input class="knob-input" type="range" id="${inputId}" name="${p.name}" data-param="${p.name}" min="${p.min}" max="${p.max}" step="${s.step}" value="${value}" /><label class="knob-label" for="${inputId}">${esc(label(p.name))}</label><output class="knob-value" for="${inputId}">${value}</output></div>`;
}

/** One control per parameter: a knob, a select for an enum, a switch for off|on, buttons for events, a number field
 * for a seed. */
export function controls(card: Card): { rack: string; events: string } {
  const spec = card.processor!.spec, id = card.path.replace('/', '-');
  const shown = spec.params.filter((p) => !HIDDEN[spec.name]?.includes(p.name));
  const size = shown.length > 8 ? 'sm' : '';
  const rack: string[] = [], events: string[] = [], preset = PRESETS[spec.name] ?? {};
  for (const p of shown) {
    const start = preset[p.name] ?? p.default;
    const ev = EVENTS[p.name];
    if (ev && card.kind !== 'effect' && card.kind !== 'meter') {
      for (const e of ev)
        events.push(`<button class="btn" data-variant="secondary" data-size="sm" type="button" data-event="${p.name}" data-value="${e.value}"${e.hold ? ' data-hold' : ''}>${e.label}</button>`);
      continue;
    }
    const inputId = `${id}-${p.name}`;
    if (p.values && p.values.length === 2 && /^(off|standby)$/.test(p.values[0]!)) {
      rack.push(`<div class="dap-switch"><input class="switch" type="checkbox" role="switch" id="${inputId}" data-param="${p.name}"${start ? ' checked' : ''} /><label for="${inputId}">${esc(label(p.name))}</label></div>`);
    } else if (p.values) {
      const options = p.values.map((v, i) => `<option value="${i}"${i === start ? ' selected' : ''}>${esc(v)}</option>`).join('');
      rack.push(`<div class="dap-field"><label class="label" for="${inputId}">${esc(label(p.name))}</label><select class="select" data-size="sm" id="${inputId}" data-param="${p.name}">${options}</select></div>`);
    } else if (p.name === 'seed') {
      rack.push(`<div class="dap-field"><label class="label" for="${inputId}">seed</label><input class="input" data-size="sm" type="number" id="${inputId}" data-param="seed" min="${p.min}" max="${p.max}" step="1" value="${p.default}" /></div>`);
    } else {
      const when = WHEN[spec.name]?.[p.name];
      rack.push(knob(id, p, size, when ? `data-when="${when[0]}=${when[1]}"` : '', start));
    }
  }
  // sample_source sizes its capacity to the sample it gets; the others show theirs.
  if (spec.capacity && spec.name !== 'sample_source') {
    const c = spec.capacity;
    rack.push(knob(id, { name: c.name, default: c.default, min: 0, max: c.max, unit: 's' }, size, 'data-capacity title="Buffer size, fixed when a run starts"'));
  }
  // Live, these cards play Render's event pattern too, until this switch stops it (site/processor-card.ts).
  if (events.length && (card.kind === 'modulator' || card.kind === 'pitch'))
    events.push(`<div class="dap-switch"><input class="switch" type="checkbox" role="switch" id="${id}-auto" data-auto checked /><label for="${id}-auto">play the pattern live</label></div>`);
  return { rack: rack.join(''), events: events.join('') };
}

/** The visual parts of a card beyond its knobs: an envelope, tachos, the band picker, a reference picker. */
function extras(card: Card): string {
  const id = card.path.replace('/', '-');
  const tacho = (key: string, title: string, attrs: string, meter: string, caption = '') =>
    `<div class="tacho" data-size="sm" data-tacho="${key}" ${attrs}><span class="tacho-label">${title}</span><meter class="tacho-meter" ${meter} aria-label="${title}"></meter><output class="tacho-value"></output>${caption ? `<span class="tacho-caption">${caption}</span>` : ''}</div>`;
  const vu = (key: string, title: string) => tacho(key, title, 'data-format="number" data-unit="dB" data-decimals="1" data-ticks="10" data-minor="1" data-rest="-60" data-sweep="90"', 'min="-60" max="3" low="-12" high="-1" optimum="-30" value="-60"', '&nbsp;');
  switch (card.path) {
    case 'modulators/envelope':
      return `<div class="envelope" id="env-${id}" data-kind="adsr" data-size="sm" data-length="2" aria-label="Envelope curve"><script type="application/json" class="envelope-source">{"delay":0,"attack":0.0005,"hold":0,"decay":1,"sustain":1,"release":0.09,"attackCurve":0,"decayCurve":0.2,"releaseCurve":0.2}</script></div>`;
    case 'filters/trapezoidal_svf':
      return `<div class="envelope" id="env-${id}" data-kind="filter" data-size="sm" aria-label="Filter response"><script type="application/json" class="envelope-source">{"bands":[{"id":"f","type":"lowpass","frequency":1000,"Q":0}]}</script></div>`;
    case 'effects/equalizer':
      return `<div class="envelope" id="env-${id}" data-kind="filter" data-size="sm" aria-label="Equalizer response"><script type="application/json" class="envelope-source">{"bands":[{"id":"low","label":"Low","type":"lowshelf","frequency":82,"Q":0.5},{"id":"band","label":"Band","type":"peaking","frequency":831,"gain":0,"Q":0.6},{"id":"high","label":"High","type":"highshelf","frequency":2637,"Q":0.5}]}</script></div>`;
    case 'effects/compressor':
      return `<div class="dap-dynamics">${COMPRESSOR_BANDS.map(([b, range]) => `<figure class="dap-curve"><div class="envelope" id="env-${id}-${b}" data-kind="dynamics" data-size="sm" data-readonly data-range="60" aria-label="${b} band, upper threshold and ratio"><script type="application/json" class="envelope-source">{"threshold":-28,"ratio":10,"knee":0,"makeup":0,"attack":0.01,"release":0.1}</script></div><figcaption><b>${b} band</b> · ${range}: output level against input level, from the band's upper threshold, upper ratio and gain</figcaption></figure>`).join('')}${levelChange(card)}</div>`;
    case 'effects/limiter':
      return `<div class="dap-dynamics"><figure class="dap-curve"><div class="envelope" id="env-${id}" data-kind="dynamics" data-size="sm" data-readonly data-range="48" aria-label="Limiter curve"><script type="application/json" class="envelope-source">{"threshold":-1,"ratio":100,"knee":0,"makeup":0,"attack":0.005,"release":0.1}</script></div><figcaption>Output level against input level: unchanged below the ceiling, held at it above</figcaption></figure>${levelChange(card)}</div>`;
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
    case 'filters/linkwitz_riley_filter':
      return `<div class="toggle-group" role="group" aria-label="Band to hear" data-type="single" data-variant="outline" data-size="sm" data-band-picker><button class="toggle" type="button" aria-pressed="false" value="low">Low band</button><button class="toggle" type="button" aria-pressed="true" value="both">Both</button><button class="toggle" type="button" aria-pressed="false" value="high">High band</button></div>`;
    case 'effects/distortion': {
      // One panel per type (shown while that type is selected), then Vital's filter and mix around the module.
      const panels = MODES.map((m) => `<div class="dap-mode" data-mode="${m.type}"${m.type === 0 ? '' : ' hidden'}><p class="dap-mode-hint"><b>${m.name}</b> · ${esc(m.hint)}</p>${knob(id, m.amount, '', '', m.amount.default)}</div>`).join('');
      const order = `<div class="dap-field"><label class="label" for="${id}-filterOrder">filter</label><select class="select" data-size="sm" id="${id}-filterOrder" data-param="filterOrder">${FILTER_ORDERS.map((o, i) => `<option value="${i}">${o}</option>`).join('')}</select></div>`;
      return `<div class="dap-modes">${panels}</div><div class="dap-rack dap-around">${order}${AROUND.map((p) => knob(id, p, 'sm', '', p.default)).join('')}</div>`;
    }
    case 'filters/upsampler':
      return `<div class="dap-rack"><div class="dap-field"><label class="label" for="${id}-shaper">distortion to oversample</label><select class="select" data-size="sm" id="${id}-shaper" data-shaper><option value="hard" selected>hard clip, +18 dB</option><option value="sine">sine fold, +18 dB</option></select></div><div class="toggle-group" role="group" aria-label="What to hear" data-type="single" data-variant="outline" data-size="sm" data-ab><button class="toggle" type="button" aria-pressed="false" value="plain">At 48 kHz</button><button class="toggle" type="button" aria-pressed="true" value="oversampled">Oversampled</button></div></div>`;
    case 'utilities/loudness_match':
      return `<div class="dap-rack"><div class="dap-field"><label class="label" for="${id}-chain">processor before the match</label><select class="select" data-size="sm" id="${id}-chain" data-chain><option value="effects/compressor" selected>compressor</option><option value="effects/adaa_saturate">saturator (adaa_saturate)</option><option value="effects/distortion">distortion</option></select></div><div class="toggle-group" role="group" aria-label="What to hear" data-type="single" data-variant="outline" data-size="sm" data-ab><button class="toggle" type="button" aria-pressed="false" value="dry">Dry</button><button class="toggle" type="button" aria-pressed="false" value="processed">Processed</button><button class="toggle" type="button" aria-pressed="true" value="matched">Processed, matched</button></div></div>`;
  }
  return '';
}

/** The compressor's bands with the frequencies its crossovers give them (src/effects/compressor.ts). */
const COMPRESSOR_BANDS = [['low', 'below 120 Hz'], ['band', '120 Hz to 2.5 kHz'], ['high', 'above 2.5 kHz']] as const;

/** A level-change tacho for the dynamics processors: output level minus input level. */
function levelChange(card: Card): string {
  if (!/^effects\/(gate|compressor|limiter)$/.test(card.path)) return '';
  return `<div class="tacho" data-size="sm" data-tacho="change" data-format="signed" data-unit="dB" data-decimals="1" data-ticks="6" data-minor="1" data-sweep="120" data-rest="0"><span class="tacho-label">Level change</span><meter class="tacho-meter" min="-24" max="12" low="-12" high="3" optimum="0" value="0" aria-label="Level change"></meter><output class="tacho-value"></output><span class="tacho-caption">output minus input</span></div>`;
}

/** Cards that analyse what they hear also take the microphone, live and as a recorded take. */
const ANALYZERS = (card: Card) => card.group === 'analysis' || card.path === 'utilities/peak_meter';

/** A card's own input picker: on the cards of CARD_INPUTS (their recording first) and the analyzers (microphone too);
 * empty for the others, which play the page's input. */
function inputPicker(card: Card): string {
  const preferred = CARD_INPUTS[card.path], analyzer = ANALYZERS(card);
  if (!preferred && !analyzer) return '';
  const id = card.path.replace('/', '-');
  const options = [['', 'page input'], ...RECORDING_TITLES, ...(analyzer ? [['mic', 'Microphone']] : [])]
    .map(([v, t]) => `<option value="${v}"${v === (preferred ?? '') ? ' selected' : ''}>${t}</option>`).join('');
  return `<div class="dap-field dap-card-input"><label class="label" for="${id}-input">input</label><select class="select" data-size="sm" id="${id}-input" data-card-input>${options}</select></div>`;
}

/** Cards that play a module's output get an on/off switch; those with an input also a loudness match against it
 * (site/routing.ts). Meters play their input, the legato and loudness_match cards their own A/B, tools no module. */
const SWITCHED: readonly Kind[] = ['effect', 'generator', 'split', 'modulator', 'pitch'];
const MATCHED: readonly Kind[] = ['effect', 'split', 'modulator'];

/** The row under a card's screen: its input picker, if any, and its switches. */
function routing(card: Card): string {
  const id = card.path.replace('/', '-');
  const toggle = (key: string, title: string, label: string, checked: boolean) =>
    `<div class="dap-switch" title="${esc(title)}"><input class="switch" type="checkbox" role="switch" id="${id}-${key}" data-${key}${checked ? ' checked' : ''} /><label for="${id}-${key}">${label}</label></div>`;
  const parts = [
    inputPicker(card),
    SWITCHED.includes(card.kind) ? toggle('power', 'Off plays the input without the module; the switch crossfades, so it never clicks', 'on', true) : '',
    MATCHED.includes(card.kind) ? toggle('match', 'Plays the module at the input\'s loudness (loudness_match, ITU-R BS.1770), so on/off compares sound, not level', 'match loudness', true) : '',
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
    case 'chords': return select('engine', 'engine', [['basic-pitch', 'Basic Pitch'], ['fusion', 'fusion'], ['nnls', 'NNLS'], ['chroma', 'chroma']], 'basic-pitch') +
      `<div class="knob" data-size="sm" data-scale="linear" data-format="time" data-default="2.4"><input class="knob-input" type="range" id="${id}-window" data-option="window" min="0.6" max="4.8" step="0.2" value="2.4" /><label class="knob-label" for="${id}-window">window</label><output class="knob-value" for="${id}-window">2.4 s</output></div>`;
    case 'resampler': return select('rate', 'target rate', ['8000', '11025', '16000', '22050', '32000', '44100', '96000'].map((v) => [v, `${Number(v) / 1000} kHz`]), '11025') +
      select('quality', 'quality', [['high', 'high'], ['fast', 'fast']], 'high');
    default: return '';
  }
}

const ICON = (name: string) => `<i data-lucide="${name}" aria-hidden="true"></i>`;

/** One card's HTML. */
export function renderCard(card: Card): string {
  const id = card.path.replace('/', '-');
  const spec = card.processor?.spec;
  const io = spec ? `${spec.inputs ?? 'n'} → ${spec.outputs ?? 'n'}` : 'tool';
  const { rack, events } = spec ? controls(card) : { rack: toolControls(card), events: '' };
  const importLine = `import { ${card.symbol} } from 'defuss-audio-processors/${card.path}';`;
  return `<article class="card dap-card" id="${id}" data-path="${card.path}" data-kind="${card.kind}" data-name="${card.name}"${spec ? ` data-inputs="${spec.inputs ?? 2}" data-outputs="${spec.outputs ?? 2}"` : ''}>
<div class="card-header dap-card-head"><div class="dap-card-title"><h3 class="card-title"><a href="#/${card.path}" data-router-link>${card.name}</a></h3><span class="badge" data-variant="outline">${io}</span><span class="dap-live-dot" aria-hidden="true"></span></div><p class="card-description">${esc(card.description)}</p><code class="dap-import">${esc(importLine)}</code></div>
<div class="card-content dap-card-body"><div class="dap-screen"><canvas class="dap-canvas" aria-hidden="true"></canvas><span class="dap-screen-label" data-screen-label>idle · Live runs it in an AudioWorklet, Render renders the input</span></div>${routing(card)}${card.path === 'effects/distortion' ? `<div class="dap-rack">${rack}</div>${extras(card)}` : `${extras(card)}${rack ? `<div class="dap-rack">${rack}</div>` : ''}`}${events ? `<div class="dap-events">${events}</div>` : ''}<div class="dap-result" data-result hidden></div></div>
<div class="card-footer dap-card-foot"><button class="btn" type="button" data-action="live" aria-pressed="false">${ICON('radio')} <span>Live</span></button><button class="btn" data-variant="outline" type="button" data-action="offline">${ICON('cpu')} <span>Render offline</span></button><a class="btn" data-variant="ghost" data-size="sm" data-action="download" hidden download="${card.name}.wav">${ICON('download')} WAV</a><output class="dap-status" data-status aria-live="polite"></output></div>
</article>`;
}

/** The sections of the page and the index links of the header. */
export function renderSections(cards: Card[]): { sections: string; index: string } {
  const sections = GROUPS.map((g) => {
    const list = cards.filter((c) => c.group === g.id);
    if (!list.length) return '';
    return `<section class="dap-section" id="${g.id}" aria-labelledby="${g.id}-title"><header class="dap-section-head"><span class="dap-eyebrow">// ${g.id} · ${list.length}</span><h2 id="${g.id}-title">${g.title}</h2><p>${esc(g.blurb)}</p><nav class="dap-chips" aria-label="${g.title}">${list.map((c) => `<a class="badge" data-variant="secondary" href="#/${c.path}" data-router-link>${c.name}</a>`).join('')}</nav></header><div class="dap-grid">${list.map(renderCard).join('\n')}</div></section>`;
  }).join('\n');
  const index = GROUPS.map((g) => `<li class="nav-menu-item"><a class="nav-menu-link" href="#/${g.id}" data-router-link>${g.title}</a></li>`).join('');
  return { sections, index };
}
