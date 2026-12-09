/** @jsxImportSource defuss */
/** The tools' option controls (moved from site/catalog.ts on 2026-12-09): a select or a knob per option of the tool's
 * call (data-option), which its host reads when it runs the tool. Markup only.
 * VERIFIED: the P3 migration check rendered every tool card equal to the string builders before. */

/** A select for option `name` of the tool's call. */
export const OptionSelect = ({ id, name, title, options, selected }: { id: string; name: string; title: string; options: readonly (readonly [string, string])[]; selected: string }) => (
  <div class="dap-field">
    <label class="label" for={`${id}-${name}`}>{title}</label>
    <select class="select" data-size="sm" id={`${id}-${name}`} data-option={name}>
      {options.map(([v, t]) => <option value={v} selected={v === selected ? true : undefined}>{t}</option>)}
    </select>
  </div>
);

/** A knob for option `name`, its range and its value text at the default. */
export const OptionKnob = ({ id, name, label, format, unit, min, max, step, value, text }: { id: string; name: string; label: string; format: string; unit?: string; min: number; max: number; step: number; value: number; text: string }) => (
  <div class="knob" data-size="sm" data-scale="linear" data-format={format} data-unit={unit} data-default={String(value)}>
    <input class="knob-input" type="range" id={`${id}-${name}`} data-option={name} min={String(min)} max={String(max)} step={String(step)} value={String(value)} />
    <label class="knob-label" for={`${id}-${name}`}>{label}</label>
    <output class="knob-value" for={`${id}-${name}`}>{text}</output>
  </div>
);

/** A switch for a yes-or-no option. */
export const OptionSwitch = ({ id, name, label, title, checked }: { id: string; name: string; label: string; title: string; checked: boolean }) => (
  <div class="dap-switch" title={title}>
    <input class="switch" type="checkbox" role="switch" id={`${id}-${name}`} data-option={name} checked={checked ? true : undefined} />
    <label for={`${id}-${name}`}>{label}</label>
  </div>
);
