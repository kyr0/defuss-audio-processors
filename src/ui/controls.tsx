/** @jsxImportSource defuss */
/** A module's controls, as every card and window shows them (moved from site/catalog.ts on 2026-12-08,
 * plans/2026-12-08_21-49_hero-rig-workflow.md P1): one control per shown parameter, a knob, a select for an enum, a
 * switch for off|on, a number field for a typed value or a seed, and buttons for events, in the module's groups
 * (layouts.ts). The behaviour binds separately (bind.ts), so the same markup renders on the server and in the page.
 * VERIFIED: the plan's migration check rendered every card's controls equal to the old string builder's. */
import type { ControlSpec, ParamSpec } from '../spec.ts';
import { BEAT_LENGTHS, BEATS } from './beats.ts';
import { CABLE_WHOLE, cableEvent, EVENTS, FACED, HIDDEN, INTEGER, INTEGER_IN, isEventParam, LABELS, NUMBER_FIELDS, OSCILLATORS, PATTERNED, PRESETS, SOLO, SWITCHES, WHEN, WHOLE } from './config.ts';
import { Knob, label } from './knob.tsx';
import { groups, shortName } from './layouts.ts';

export interface ControlsProps {
  spec: ControlSpec;
  /** The id prefix of the controls: `${id}-${param}`. */
  id: string;
  /** How the host plays the module (site/catalog.ts's kinds): an effect shows only the events named for effects, a
   * meter none. */
  kind?: string;
}

/** Whether parameter `p` is an event of the module played as `kind` (buttons rather than a control): an effect's
 * parameters share names with the generators' events (stutter's gate is a length), so an effect gets only the events
 * named for effects, and a meter none. */
const isEvent = (p: ParamSpec, kind: string) => isEventParam(p.name, kind);

/** The parameters the module's view turns with a knob, the ones a parameter cable can move (src/ui/patch): shown,
 * neither an event nor a choice, a typed value, a seed or a whole number. */
export function knobParams(spec: ControlSpec, kind = 'effect'): ParamSpec[] {
  return spec.params.filter((p) => !HIDDEN[spec.name]?.includes(p.name) && !isEvent(p, kind) && !p.values && !NUMBER_FIELDS[spec.name]?.includes(p.name)
    && p.name !== 'seed' && !INTEGER.has(p.name) && !INTEGER_IN[spec.name]?.includes(p.name) && p.max > p.min);
}

/** The parameters a parameter cable can move or fire (src/ui/patch), in the spec's order: the knobs, the notes and
 * tempi the knobs turn in whole steps (CABLE_WHOLE), and the events a cable fires (CABLE_EVENTS). */
export function cableParams(spec: ControlSpec, kind = 'effect'): ParamSpec[] {
  const knobs = new Set(knobParams(spec, kind).map((p) => p.name));
  // an event may list its values (the envelope's gate: off, on); a cable writes 1 and 0
  return spec.params.filter((p) => knobs.has(p.name) || (!HIDDEN[spec.name]?.includes(p.name) && p.max > p.min
    && ((CABLE_WHOLE.has(p.name) && !p.values && !isEvent(p, kind)) || cableEvent(p.name, kind))));
}

/** The rack (the parameter controls in their groups) and the events (buttons and the pattern switches). */
export function controls({ spec, id, kind = 'effect' }: ControlsProps): { rack: JSX.Element[]; events: JSX.Element[] } {
  const shown = FACED.has(spec.name) ? [] : spec.params.filter((p) => !HIDDEN[spec.name]?.includes(p.name));
  const size = shown.length > 8 ? 'sm' : '';
  const control = new Map<string, JSX.Element | JSX.Element[]>(), events: JSX.Element[] = [], preset = PRESETS[spec.name] ?? {};
  const text = (name: string) => LABELS[spec.name]?.[name] ?? label(shortName(spec.name, name));
  // a control (and a group of them) shown only while another parameter has one value
  const when = (names: readonly string[]) => {
    const all = names.map((n) => WHEN[spec.name]?.[n]), first = all[0];
    return first && all.every((w) => w?.[0] === first[0] && w[1] === first[1]) ? `${first[0]}=${first[1]}` : undefined;
  };
  for (const p of shown) {
    const start = preset[p.name] ?? p.default;
    if (isEvent(p, kind)) {
      for (const e of EVENTS[p.name]!)
        events.push(<button class="btn" data-variant="secondary" data-size="sm" type="button" data-event={p.name} data-value={e.value} data-hold={e.hold ? true : undefined}>{e.label}</button>);
      continue;
    }
    const inputId = `${id}-${p.name}`;
    const solo = SOLO[spec.name]?.[p.name]?.join(',');
    if ((p.values && p.values.length === 2 && /^(off|standby)$/.test(p.values[0]!)) || SWITCHES[spec.name]?.includes(p.name)) {
      control.set(p.name, <div class="dap-switch"><input class="switch" type="checkbox" role="switch" id={inputId} data-param={p.name} data-solo={solo} checked={start ? true : undefined} /><label for={inputId}>{text(p.name)}</label></div>);
    } else if (p.values) {
      control.set(p.name, <div class="dap-field" data-when={when([p.name])}><label class="label" for={inputId}>{text(p.name)}</label><select class="select" data-size="sm" id={inputId} data-param={p.name} data-solo={solo}>{p.values.map((v, i) => <option value={i} selected={i === start ? true : undefined}>{v}</option>)}</select></div>);
    } else if (NUMBER_FIELDS[spec.name]?.includes(p.name)) {
      // a value typed in, not turned: the interpolator's target spans ±1,000,000
      control.set(p.name, <div class="dap-field"><label class="label" for={inputId}>{text(p.name)}</label><input class="input" data-size="sm" type="number" id={inputId} data-param={p.name} min={p.min} max={p.max} step="any" value={start} /></div>);
    } else if (p.name === 'seed') {
      control.set(p.name, <div class="dap-field"><label class="label" for={inputId}>seed</label><input class="input" data-size="sm" type="number" id={inputId} data-param="seed" min={p.min} max={p.max} step="1" value={p.default} /></div>);
    } else {
      const cond = when([p.name]);
      const knob = <Knob id={id} param={p} size={size} attrs={cond ? { 'data-when': cond } : {}} value={start} integer={INTEGER.has(p.name) || INTEGER_IN[spec.name]?.includes(p.name) || WHOLE.has(spec.name)} text={text(p.name)} />;
      const beats = BEATS[spec.name]?.includes(p.name)
        ? <div class="dap-field"><label class="label" for={`${inputId}-beats`}>{`${text(p.name)} in beats`}</label><select class="select" data-size="sm" id={`${inputId}-beats`} data-beats={p.name}><option value="">free (seconds)</option>{BEAT_LENGTHS.map(([t, b]) => <option value={b}>{t}</option>)}</select></div>
        : null;
      control.set(p.name, beats ? [knob, beats] : knob);
    }
  }
  // The controls in their groups (layouts.ts): a titled fieldset each, or the bare controls for one untitled group.
  const rack: JSX.Element[] = groups(spec.name, [...control.keys()]).flatMap((g) => g.title
    ? [<fieldset class="dap-group" data-group={g.title} data-when={when(g.params)}><legend>{g.title}</legend>{g.params.map((n) => control.get(n)!)}</fieldset>]
    : g.params.flatMap((n) => control.get(n)!));
  // sample_source sizes its capacity to the sample it gets; the others show theirs.
  if (spec.capacity && spec.name !== 'sample_source') {
    const c = spec.capacity;
    const buffer = <Knob id={id} param={{ name: c.name, default: c.default, min: 0, max: c.max, unit: 's' }} size={size} attrs={{ 'data-capacity': true, title: 'Buffer size, fixed when a run starts' }} />;
    const grouped = rack.some((g) => (g as unknown as { type?: string }).type === 'fieldset');
    rack.push(grouped ? <fieldset class="dap-group"><legend>Buffer</legend>{buffer}</fieldset> : buffer);
  }
  // The oscillators play a pulsed note pattern by default, a steady tone with this switch off (site/pulse.ts). In a
  // patch, MIDI plays a producer or starts a triggered modulator, so it has no pattern.
  const patterned = kind !== 'producer' && kind !== 'triggered' && kind !== 'sequencer';
  if (OSCILLATORS.has(spec.name) && patterned)
    events.push(<div class="dap-switch"><input class="switch" type="checkbox" role="switch" id={`${id}-auto`} data-auto checked /><label for={`${id}-auto`}>pattern pulsed</label></div>);
  // Live, these cards play Render's event pattern too, until this switch stops it (site/processor-card.ts).
  if (events.length && PATTERNED.has(spec.name) && patterned)
    events.push(<div class="dap-switch"><input class="switch" type="checkbox" role="switch" id={`${id}-auto`} data-auto checked /><label for={`${id}-auto`}>play the pattern live</label></div>);
  return { rack, events };
}
