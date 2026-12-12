/** How a module's card arranges its controls: the groups its parameters sit in, by meaning, in the order a musician
 * reaches for them (plans/2026-12-05_22-48_card-ux.md, decision 1). site/catalog.ts renders each group as a titled
 * fieldset; a module without an entry shows its parameters as one untitled group, so a new module still renders.
 * VERIFIED: tests/site/catalog.test.ts checks that every shown parameter of a module with an entry sits in exactly
 * one group and that every grouped name is a parameter of the module. */
import { TUNING } from '../midi/transform.ts';

export interface Group {
  title: string;
  params: readonly string[];
}

/** Prefixes a group's labels drop, because its title already says them ("Low" holds lowGain, labelled "gain"). */
const PREFIXES: Record<string, Record<string, string>> = {
  multiband_compressor: { Low: 'low', Mid: 'band', High: 'high' },
  equalizer: { Low: 'low', Mid: 'band', High: 'high' },
  parametric_eq: Object.fromEntries(Array.from({ length: 8 }, (_, k) => [`Band ${k + 1}`, `b${k + 1}`])),
};

const steps = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, k) => `step${from + k}`);
const vitalFilter = (extra: readonly string[] = []): [string, readonly string[]][] =>
  [['Filter', ['style', 'cutoff', 'resonance', 'blend', ...extra]], ['Drive', ['drive']], ['Quality', ['oversampling']]];
const band = (prefix: string, title: string): [string, readonly string[]] =>
  [title, [`${prefix}UpperThreshold`, `${prefix}UpperRatio`, `${prefix}LowerThreshold`, `${prefix}LowerRatio`, `${prefix}Gain`]];
const eqBand = (prefix: string, title: string): [string, readonly string[]] =>
  [title, [`${prefix}Mode`, `${prefix}Cutoff`, `${prefix}Gain`, `${prefix}Resonance`]];

/** The groups by module name (the spec's `name`). */
const LAYOUTS: Record<string, [string, readonly string[]][]> = {
  // dynamics
  // High on top, as on a frequency axis; site.css gives each band its own row, Global and Crossovers share the last
  multiband_compressor: [band('high', 'High'), band('band', 'Mid'), band('low', 'Low'),
    ['Global', ['attack', 'release', 'enabledBands', 'mix']], ['Crossovers', ['lowCrossover', 'highCrossover']]],
  limiter: [['Input', ['gain']], ['Limit', ['ceiling', 'release']]],
  dynamic_eq: [['Band', ['type', 'frequency', 'q', 'gain']], ['Dynamics', ['mode', 'threshold', 'ratio', 'range', 'attack', 'release']],
    ['Detector', ['detectorFrequency', 'detectorQ', 'listen']]],
  equalizer: [eqBand('high', 'High'), eqBand('band', 'Mid'), eqBand('low', 'Low')],
  parametric_eq: Array.from({ length: 8 }, (_, k): [string, readonly string[]] =>
    [`Band ${k + 1}`, ['Type', 'Frequency', 'Gain', 'Q', 'Slope', 'Channel'].map((p) => `b${k + 1}${p}`)]),
  sidechain_compressor: [['Detector', ['source', 'keyHighpass', 'detector', 'listen']], ['Curve', ['threshold', 'ratio', 'knee', 'makeup']],
    ['Timing', ['attack', 'release', 'lookahead']], ['Output', ['mix']]],
  sidechain_eq: [['Band', ['type', 'frequency', 'q', 'gain']], ['Dynamics', ['mode', 'threshold', 'ratio', 'range', 'attack', 'release']],
    ['Detector', ['source', 'detectorFrequency', 'detectorQ', 'listen']]],
  stereo_imager: [['Width', ['width', 'lowWidth', 'highWidth']], ['Bands', ['lowCrossover', 'highCrossover']], ['Mono', ['monoBelow']], ['Monitor', ['output']]],
  volume_shaper: [['Rhythm', ['bpm', 'division', 'phase']], ['Shape', ['shape', 'depth', 'edge']]],
  gate: [['Threshold', ['threshold', 'hysteresis', 'range']], ['Mode', ['mode', 'ratio']], ['Detector', ['keyHighpass']], ['Timing', ['attack', 'hold', 'release']]],
  sidechain_gate: [['Threshold', ['threshold', 'hysteresis', 'range']], ['Mode', ['mode', 'ratio']], ['Detector', ['keyHighpass']], ['Timing', ['attack', 'hold', 'release']]],
  transient_shaper: [['Attack', ['attack', 'speed']], ['Sustain', ['sustain', 'length']], ['Output', ['output', 'mix']]],
  adaa_saturate: [['Drive', ['shape', 'drive']], ['Output', ['output', 'mix']], ['Quality', ['oversampling']]],
  clipper: [['Drive', ['drive', 'knee']], ['Output', ['ceiling', 'output', 'mix', 'delta']], ['Quality', ['oversampling', 'safety']]],
  envelope_follower: [['Detector', ['detector', 'attack', 'release']], ['Range', ['low', 'high', 'invert']]],
  // tone, time and space
  exciter: [['Band', ['frequency']], ['Harmonics', ['drive', 'even', 'tone']], ['Mix', ['amount', 'listen']], ['Quality', ['oversampling']]],
  delay: [['Time', ['style', 'frequency', 'frequencyAux']], ['Feedback', ['feedback', 'damping']], ['Tone', ['filterCutoff', 'filterSpread']], ['Mix', ['wet']]],
  chorus: [['Motion', ['frequency', 'modDepth', 'voices']], ['Delay', ['delay1', 'delay2']], ['Tone', ['filterCutoff', 'filterSpread']], ['Mix', ['wet', 'feedback']]],
  flanger: [['Motion', ['frequency', 'modDepth', 'phaseOffset']], ['Tone', ['center']], ['Mix', ['wet', 'feedback']]],
  phaser: [['Motion', ['rate', 'modDepth', 'phaseOffset']], ['Tone', ['center', 'feedback', 'blend']], ['Mix', ['mix']]],
  reverb: [['Space', ['size', 'decay', 'delay']], ['Input filter', ['preLowCutoff', 'preHighCutoff']],
    ['Damping', ['lowCutoff', 'lowGain', 'highCutoff', 'highGain']], ['Motion', ['chorusAmount', 'chorusFrequency']], ['Mix', ['wet']]],
  // the program first, then the space and its decay, its color and motion, the filters and EQs, the dynamics, the level
  defuss_reverb: [['Program', ['preset', 'mode']],
    ['Space', ['decay', 'size', 'preDelay', 'diffusion', 'early', 'bloom', 'width', 'distance', 'clarity', 'spaceX', 'spaceY']],
    ['Decay shape', ['lowRatio', 'lowHz', 'midRatio', 'midHz', 'highRatio', 'highHz']], ['Motion', ['modRate', 'modDepth', 'shimmer', 'seed']],
    ['Wet filter', ['lowCut', 'highCut', 'brightness']],
    ['Pre EQ', ['preLowHz', 'preLowDb', 'preMidHz', 'preMidDb', 'preMidQ', 'preHighHz', 'preHighDb']],
    ['Post EQ', ['eqLowHz', 'eqLowDb', 'eqMidHz', 'eqMidDb', 'eqMidQ', 'eqHighHz', 'eqHighDb']], ['Color', ['drive', 'bits']],
    ['Dynamics', ['duck', 'duckBeats', 'gateThreshold', 'gateAttack', 'gateHold', 'gateRelease']], ['Freeze', ['freeze', 'captureMs']],
    ['Tempo', ['tempo', 'preBeats']], ['Level', ['wet', 'inputGain', 'outputGain', 'gainMatch']]],
  frequency_shifter: [['Shift', ['shift', 'mode', 'spread']], ['Mix', ['mix', 'feedback']]],
  pitch_shifter: [['Pitch', ['semitones', 'cents']], ['Formant', ['formant', 'formantShift']], ['Mix', ['mix']]],
  vocoder: [['Bands', ['bands', 'lowFrequency', 'highFrequency', 'q', 'formantShift']], ['Envelope', ['attack', 'release']],
    ['Character', ['flatten', 'unvoiced']], ['Output', ['mix', 'gain']]],
  stutter: [['Rhythm', ['active', 'bpm', 'division']], ['Shape', ['gate', 'decay', 'fade']], ['Pitch', ['pitch', 'reverse']]],
  // filters
  svf_filter: vitalFilter(['gain']),
  ladder_filter: vitalFilter(),
  diode_filter: vitalFilter(),
  dirty_filter: vitalFilter(),
  sallen_key_filter: vitalFilter(),
  phaser_filter: vitalFilter(['clean']),
  comb_filter: [['Comb', ['transpose', 'resonance']], ['Filter', ['style', 'cutoff', 'blend']]],
  formant_filter: [['Vowel', ['style', 'x', 'y']], ['Voice', ['transpose', 'resonance', 'spread']]],
  // modulators, producers, utilities
  envelope: [['Times', ['delay', 'attack', 'hold', 'decay', 'release']], ['Level', ['sustain']], ['Curves', ['attackPower', 'decayPower', 'releasePower']]],
  random_lfo: [['Rate', ['sync', 'frequency', 'tempo', 'bpm', 'note']], ['Shape', ['style', 'stereo', 'clockSync', 'seed']]],
  synth_lfo: [['Rate', ['sync', 'frequency', 'tempo', 'bpm', 'note']], ['Shape', ['shape', 'smoothMode', 'smoothTime']],
    ['Phase', ['mode', 'phase', 'stereo', 'fade', 'delay']]],
  step_gate: [['Rhythm', ['bpm', 'division', 'steps', 'swing']], ['Shape', ['length', 'attack', 'release', 'depth', 'stereo']], ['Steps', steps(1, 16)]],
  sine: [['Pitch', ['note', 'cents']], ['Wave', ['phase', 'polarity']], ['Output', ['level', 'antialias']]],
  saw: [['Pitch', ['note', 'cents']], ['Wave', ['direction', 'phase', 'polarity']], ['Output', ['level', 'antialias']]],
  triangle: [['Pitch', ['note', 'cents']], ['Wave', ['symmetry', 'phase', 'polarity']], ['Output', ['level', 'antialias']]],
  square: [['Pitch', ['note', 'cents']], ['Wave', ['width', 'phase', 'polarity']], ['Output', ['level', 'antialias']]],
  sample_source: [['Pitch', ['transpose', 'tune']], ['Playback', ['loop', 'bounce', 'randomStart']], ['Output', ['level', 'pan']]],
  portamento_slope: [['Glide', ['source', 'target', 'time', 'slope']], ['Voices', ['scale', 'force', 'notesHeld']]],
  // one group per algorithm, shown while it is chosen (config.ts WHEN)
  midi_transformer: [['Algorithm', ['algorithm']], ["Can't Go Wrong", ['key', 'scale']], ['Note Repeater', ['repeats', 'delay']],
    ['Microtuner', TUNING], ['Humanizer', ['mode', 'timing', 'velocity', 'detune']]],
};

/** The groups of a module's shown controls, in order: its entry's groups with the names it shows, then any shown
 * name the entry lacks in a last group, so a parameter added later still appears. Without an entry, one untitled
 * group of everything shown. */
export function groups(module: string, shown: readonly string[]): Group[] {
  const entry = LAYOUTS[module];
  if (!entry) return [{ title: '', params: shown }];
  const visible = new Set(shown), placed = new Set<string>();
  const out: Group[] = [];
  for (const [title, params] of entry) {
    const here = params.filter((p) => visible.has(p));
    here.forEach((p) => placed.add(p));
    if (here.length) out.push({ title, params: here });
  }
  const rest = shown.filter((p) => !placed.has(p));
  if (rest.length) out.push({ title: 'More', params: rest });
  return out;
}

/** A parameter's name as its group shows it: without the group's prefix ("lowUpperThreshold" in Low is
 * "upperThreshold"), else unchanged. */
export function shortName(module: string, param: string): string {
  for (const [title, params] of LAYOUTS[module] ?? []) {
    const prefix = PREFIXES[module]?.[title];
    if (prefix && params.includes(param) && param.startsWith(prefix) && param.length > prefix.length)
      return param[prefix.length]!.toLowerCase() + param.slice(prefix.length + 1);
  }
  return param;
}

/** The names a module's entry groups, for the catalog test; undefined without an entry. */
export const grouped = (module: string): string[] | undefined => LAYOUTS[module]?.flatMap(([, params]) => [...params]);
