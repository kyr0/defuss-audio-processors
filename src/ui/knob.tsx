/** @jsxImportSource defuss */
/** A knob for one parameter, as every card and window shows it: defuss-shadcn's knob markup (the knob script draws it),
 * its scale and readout chosen from the parameter's unit and range (moved from site/catalog.ts on 2026-12-08,
 * plans/2026-12-08_21-49_hero-rig-workflow.md P1).
 * VERIFIED: the migration check of that plan rendered every card's knobs equal to the old string builder's. */
import type { ParamRange } from '../modulation.ts';
import type { ParamSpec } from '../spec.ts';
import { INTEGER } from './config.ts';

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

/** A parameter's range in its knob's scale, for Live.modulate: a cable then moves the knob, not the raw value. */
export function paramRange(p: ParamSpec): ParamRange {
  const s = knobStyle(p);
  const scale = s.scale === 'exponential' ? { kind: 'exponential' as const } : s.scale === 'power' ? { kind: 'power' as const, exponent: s.exponent! } : { kind: 'linear' as const };
  return { min: p.min, max: p.max, scale };
}

/** A parameter's name as a label: "lowGain" reads "low gain". */
export const label = (name: string): string => name.replace(/([a-z])([A-Z0-9])/g, '$1 $2').toLowerCase();

export interface KnobProps {
  /** The card's or window's id prefix: the input's id is `${id}-${param.name}`. */
  id: string;
  param: ParamSpec;
  /** defuss-shadcn's knob size, "sm" or none. */
  size?: string;
  /** Further attributes on the knob element (data-when, data-capacity, data-site, title). */
  attrs?: Record<string, string | true>;
  value?: number;
  integer?: boolean;
  text?: string;
}

export function Knob({ id, param: p, size = '', attrs = {}, value = p.default, integer, text = label(p.name) }: KnobProps) {
  const s = knobStyle(p, integer), inputId = `${id}-${p.name}`;
  return (
    <div class="knob" data-size={size || undefined} data-scale={s.scale} data-format={s.format} data-unit={s.unit || undefined}
      data-exponent={s.exponent} data-origin={s.origin} data-default={p.default} data-ticks={s.step === '1' && p.max - p.min <= 48 ? true : undefined} {...attrs}>
      <input class="knob-input" type="range" id={inputId} name={p.name} data-param={p.name} min={p.min} max={p.max} step={s.step} value={value} />
      <label class="knob-label" for={inputId}>{text}</label>
      <output class="knob-value" for={inputId}>{value}</output>
    </div>
  );
}
