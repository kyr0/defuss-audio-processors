/** @jsxImportSource defuss */
/** A module's view: the routing row (on, Gain compensation), the screens, the module's own figures, its controls and
 * its events, as a card shows them below its header and a window shows them whole (plans/2026-12-08_21-49_hero-rig-
 * workflow.md P1, moved from site/catalog.ts on 2026-12-08). Markup only; bind.ts gives it behaviour, so the page and
 * the build render the same thing.
 * Why one view for cards and windows rather than a window copy of the card: the window is required to show the module
 * "1:1" as its card does; one component makes that hold by construction.
 * VERIFIED: the plan's migration check rendered every card's body equal to the old string builder's. */
import type { ControlSpec } from '../spec.ts';
import { controls } from './controls.tsx';

/** Markup the host already has as a string (the site's figures not yet moved to components), kept as it is.
 * `display: contents` (site.css) keeps the wrapper out of the layout. */
export const Raw = ({ html }: { html: string }) => (html ? <div class="dap-raw" data-raw dangerouslySetInnerHTML={{ __html: html }} /> : null);

interface ScreenProps {
  tag?: string;
  label: string;
  before?: boolean;
  center?: JSX.Element[];
}

/** One canvas screen with its label (the host writes it while playing) and its BEFORE or AFTER tag. */
export function Screen({ tag, label, before, center }: ScreenProps) {
  return (
    <div class="dap-screen" data-before={before ? true : undefined}>
      <canvas class="dap-canvas" aria-hidden="true"></canvas>
      <span class="dap-screen-label" data-screen-label={before ? undefined : true}>{label}</span>
      {tag ? <span class="dap-screen-tag">{tag}</span> : null}
      {center?.length ? <div class="dap-screen-center">{center}</div> : null}
    </div>
  );
}

/** What a card's screens hold while nothing plays (site/card.ts): the input pickers over the Live and Render buttons,
 * and one hint row per button, level with it. A window has no idle state. */
export interface Idle {
  /** The input pickers' markup. */
  pickers: string[];
}

const idleSlot = (idle: Idle) => <div class="dap-idle-actions" data-idle-actions dangerouslySetInnerHTML={{ __html: idle.pickers.join('') }} />;
const idleHint = (idle: Idle) => (
  <p class="dap-screen-hint" data-idle-hint>
    {idle.pickers.map(() => <span></span>)}
    <span>…runs live in an AudioWorklet</span>
    <span>…renders the output to a WAV file</span>
  </p>
);

/** The screens: in (BEFORE) and out (AFTER) for a module that has an input, else one. */
export function Screens({ pair, idle }: { pair: boolean; idle?: Idle }) {
  const out = idle ? 'idle' : 'out';
  return pair
    ? <div class="dap-screens"><Screen tag="before" label="in" before center={idle ? [idleSlot(idle)] : []} /><Screen tag="after" label={out} center={idle ? [idleHint(idle)] : []} /></div>
    : <Screen label={out} center={idle ? [idleSlot(idle), idleHint(idle)] : []} />;
}

/** The row over the screens: the on/off switch at the left, Gain compensation (the loudness match) at the right. */
export function RoutingRow({ id, power, match }: { id: string; power: boolean; match: boolean }) {
  if (!power && !match) return null;
  const toggle = (key: string, title: string, text: string) => (
    <div class="dap-switch" title={title}>
      <input class="switch" type="checkbox" role="switch" id={`${id}-${key}`} {...{ [`data-${key}`]: true }} checked />
      <label for={`${id}-${key}`}>{text}</label>
    </div>
  );
  return (
    <div class="dap-routing">
      {power ? toggle('power', 'Off plays the input without the module; the switch crossfades, so it never clicks', 'on') : null}
      {match ? toggle('match', 'Plays the module at the input\'s loudness (loudness_match, ITU-R BS.1770), so on/off compares sound, not level; paused while a solo or listen mode plays', 'Gain compensation') : null}
    </div>
  );
}

export interface ModuleViewProps {
  /** The module; none for a tool, whose controls come as `rack`. */
  spec?: ControlSpec;
  /** The id prefix of the controls. */
  id: string;
  /** How the host plays it (site/catalog.ts's kinds). */
  kind?: string;
  /** The on/off switch and the Gain compensation switch. */
  power?: boolean;
  match?: boolean;
  /** Two screens (in and out) or one. */
  pair?: boolean;
  /** A card's idle screens; a window has none. */
  idle?: Idle;
  /** The module's own figures: a component, or markup the host still builds as a string. */
  extras?: JSX.Element | JSX.Element[] | string | null;
  /** The figures after the controls instead of before them (the distortion card). */
  extrasLast?: boolean;
  /** A tool's controls, as markup. */
  rack?: string | JSX.Element | JSX.Element[];
  /** The screens; a recorder draws its own charts. */
  screens?: boolean;
}

/** The view's body: routing row, screens, figures, rack, events, and the result panel the host fills. */
export function ModuleView({ spec, id, kind, power = false, match = false, pair = false, idle, extras, extrasLast = false, rack: toolRack, screens = true }: ModuleViewProps) {
  const { rack, events } = spec ? controls({ spec, id, kind }) : { rack: [], events: [] };
  const figures = typeof extras === 'string' ? <Raw html={extras} /> : extras ?? null;
  const racked = spec ? (rack.length ? <div class="dap-rack">{rack}</div> : null)
    : typeof toolRack === 'string' ? (toolRack ? <div class="dap-rack" dangerouslySetInnerHTML={{ __html: toolRack }} /> : null)
    : toolRack ? <div class="dap-rack">{toolRack}</div> : null;
  return (
    <div class="card-content dap-card-body">
      <RoutingRow id={id} power={power} match={match} />
      {screens ? <Screens pair={pair} idle={idle} /> : null}
      {extrasLast ? racked : figures}
      {extrasLast ? figures : racked}
      {events.length ? <div class="dap-events">{events}</div> : null}
      <div class="dap-result" data-result hidden></div>
    </div>
  );
}
