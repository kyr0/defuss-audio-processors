/** @jsxImportSource defuss */
/** The readouts of the module views (moved from site/catalog.ts on 2026-12-09, plans/2026-12-08_21-49_hero-rig-workflow.md
 * P3): defuss-shadcn tachos and a list of figures. The host writes them while it plays (a card's session reads the
 * module's outputs); markup only.
 * VERIFIED: the P3 migration check rendered every card equal to the string builders before. */

/** A tacho named `name` (data-tacho, the host finds it by that) with its scale (`attrs`) and its meter's range. */
export function Tacho({ name, title, attrs, meter, caption }: { name: string; title: string; attrs: Record<string, string>; meter: Record<string, string>; caption?: string }) {
  return (
    <div class="tacho" data-size="sm" data-tacho={name} {...attrs}>
      <span class="tacho-label">{title}</span>
      <meter class="tacho-meter" {...meter} aria-label={title}></meter>
      <output class="tacho-value"></output>
      {caption ? <span class="tacho-caption">{caption}</span> : null}
    </div>
  );
}

/** A level meter in dBFS. */
export const Vu = ({ name, title }: { name: string; title: string }) => (
  <Tacho name={name} title={title} attrs={{ 'data-format': 'number', 'data-unit': 'dB', 'data-decimals': '1', 'data-ticks': '10', 'data-minor': '1', 'data-rest': '-60', 'data-sweep': '90' }}
    meter={{ min: '-60', max: '3', low: '-12', high: '-1', optimum: '-30', value: '-60' }} caption={' '} />
);

/** The dynamics processors' level change: output level minus input level, which the host measures. */
export const LevelChange = () => (
  <Tacho name="change" title="Level change" attrs={{ 'data-format': 'signed', 'data-unit': 'dB', 'data-decimals': '1', 'data-ticks': '6', 'data-minor': '1', 'data-sweep': '120', 'data-rest': '0' }}
    meter={{ min: '-24', max: '12', low: '-12', high: '3', optimum: '0', value: '0' }} caption="output minus input" />
);

/** Figures the host fills in (data-stat), each under its title. */
export const Stats = ({ items }: { items: readonly (readonly [string, string])[] }) => (
  <dl class="dap-stats" data-stats>{items.map(([title, name]) => <div><dt>{title}</dt><dd data-stat={name}>-</dd></div>)}</dl>
);
