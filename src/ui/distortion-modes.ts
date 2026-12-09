/** The distortion card's controls. The module has one amount for all six types, `drive` in dB, which each type reads
 * as something else (c/effects/distortion.h): a gain for the four curves, a rounding step for the crusher, a hold
 * period for the down sampler. The card gives every type its own knob in that type's unit, remembers each one, and
 * converts it to `drive` here; around the module it adds what Vital's DistortionModule adds around its Distortion: a
 * filter before or after it (Vital's DigitalSvf, this package's filters/svf_filter) and a dry/wet mix, plus an output
 * level. A DC filter follows the module. Why converted knobs rather than one drive knob: "12 dB" says nothing about a
 * crusher's resolution or a down sampler's rate, while "4 bits" and "2 kHz" do.
 * VERIFIED: tests/site/distortion-modes.test.ts renders the module at converted drives and oversampling 1x (at 2x the
 * decimator band-limits the crusher's and the down sampler's steps): bit crush at b bits leaves
 * 2^b + 1 levels on a full-scale ramp (2, 4, 8 bits), the down sampler at f Hz refreshes its hold f times per second
 * within 2% (500, 2000, 8000 Hz), and fold gain g is the module's gain within 0.5% (1 to 30). */
import type { ParamSpec } from '../spec.ts';

export interface Mode { type: number; name: string; amount: ParamSpec; hint: string }

/** One knob per type, in the order of the module's `type` values. */
export const MODES: readonly Mode[] = [
  { type: 0, name: 'soft clip', amount: { name: 'softDrive', default: 12, min: -30, max: 30, unit: 'dB' }, hint: 'tanh of the input times the drive gain' },
  { type: 1, name: 'hard clip', amount: { name: 'hardDrive', default: 9, min: -30, max: 30, unit: 'dB' }, hint: 'the input times the drive gain, clamped to ±1' },
  { type: 2, name: 'linear fold', amount: { name: 'linearFold', default: 3, min: 1, max: 31.6, unit: '×' }, hint: 'gain, then every peak past ±1 folds back as a triangle' },
  { type: 3, name: 'sine fold', amount: { name: 'sineFold', default: 3, min: 1, max: 31.6, unit: '×' }, hint: 'gain, then a sine of it: smooth folds' },
  { type: 4, name: 'bit crush', amount: { name: 'bits', default: 4, min: 1, max: 16 }, hint: 'the input rounded to 2^bits steps across ±1' },
  { type: 5, name: 'down sample', amount: { name: 'rate', default: 2000, min: 100, max: 20000, unit: 'Hz' }, hint: 'sample and hold at this rate (without a filter at 1x)' },
];

/** The controls around the module: the filter's position and settings, the mix and the output level. */
export const FILTER_ORDERS = ['off', 'before', 'after'] as const;
export const AROUND: readonly ParamSpec[] = [
  { name: 'cutoff', default: 2000, min: 20, max: 20000, unit: 'Hz' },
  { name: 'resonance', default: 0.3, min: 0, max: 1 },
  { name: 'blend', default: 0, min: 0, max: 2 },
  { name: 'mix', default: 1, min: 0, max: 1 },
  { name: 'output', default: -6, min: -24, max: 12, unit: 'dB' },
];

const MIN = -30, MAX = 30;
const clamp = (db: number) => Math.min(MAX, Math.max(MIN, db));

/** The module's `drive` in dB for `value` of type `type`'s own knob, inverting Distortion::driveDbScale,
 * bitCrushScale and downSampleScale. */
export function driveFor(type: number, value: number): number {
  switch (type) {
    // gain g = 2^(drive / 6.02)
    case 2: case 3: return clamp(6.02 * Math.log2(value));
    // step q = d^2 with d = (drive + 30) / 60; 2^bits steps across [-1, 1] make q = 2 / 2^bits
    case 4: return clamp(60 * Math.sqrt(2 / 2 ** value) - 30);
    // a hold every 2 P samples, P = 0.99 / (1 - d)^2 x sampleRate / 88200 pairs: rate = 44100 (1 - d)^2 / 0.99
    case 5: return clamp(60 * (1 - Math.sqrt((0.99 * value) / 44100)) - 30);
    default: return clamp(value);
  }
}

/** The knob of `type` read from the card's parameter values. */
export function amountOf(type: number, params: Record<string, number>): number {
  const mode = MODES[type] ?? MODES[0]!;
  return params[mode.amount.name] ?? mode.amount.default;
}

/** A line saying what the current type does at its setting. */
export function describeMode(type: number, params: Record<string, number>): string {
  const mode = MODES[type] ?? MODES[0]!, v = amountOf(type, params), drive = driveFor(type, v);
  const setting = type === 4 ? `${Math.round(v)} bits` : type === 5 ? `${(v / 1000).toFixed(2)} kHz` : type >= 2 ? `gain ×${v.toFixed(1)}` : `drive ${v.toFixed(1)} dB`;
  return `${mode.name}, ${setting} (module drive ${drive.toFixed(1)} dB): ${mode.hint}`;
}

/** The filter's svf_filter parameters from the distortion view's knobs; its response view measures them too. */
export const filterParams = (p: Record<string, number>) => ({ cutoff: p.cutoff!, resonance: p.resonance!, blend: p.blend! });
/** The distortion module's own parameters from its view's knobs (one amount knob per type). */
export const moduleParams = (p: Record<string, number>) => ({ type: p.type!, drive: driveFor(p.type!, amountOf(p.type!, p)), oversampling: p.oversampling ?? 1 });
