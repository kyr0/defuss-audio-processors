/** A module view's behaviour (plans/2026-12-08_21-49_hero-rig-workflow.md P1, taken from site/processor-card.ts on
 * 2026-12-08): its controls report to a host, which plays the module somewhere (a card's own session, a node of the
 * hero's rig). The view keeps no state of its own: the controls are the parameters' single source, and `params()`
 * reads them back.
 * Why a host rather than the card's methods: the same view runs in a card and in a rig window, which play the module in
 * different graphs; the host is the one thing that differs.
 * VERIFIED: e2e/docs.ts turns knobs, presses Gate and Note on, toggles a step and moves the vowel on the cards, which
 * bind through this. */
import { bindSteps, type SetParam } from './pads.tsx';

/** The events a view keeps for its module to hear at start, in order, after the parameters: its data-sequence element's
 * data-events (the volume shaper's custom shape, whose points are a sequence of index, x and y). A host replays them when
 * it starts the module, live or offline, so what the view shows is what plays from the first sample. */
export function sequenceOf(root: ParentNode): { param: string; value: number }[] {
  const text = root.querySelector<HTMLElement>('[data-sequence]')?.dataset.events;
  if (!text) return [];
  try {
    const events = JSON.parse(text) as unknown;
    return Array.isArray(events) ? events.filter((e): e is { param: string; value: number } => typeof e?.param === 'string' && Number.isFinite(e?.value)) : [];
  } catch {
    return [];
  }
}

/** What a host tells a view about playback, as DOM events on the view's root (the volume shaper's and the LFO's curve
 * editors draw a playback cursor and an input's ghost from them): `dap-play` when its module starts playing, with the
 * audio context and the context time of the module's first frame; `dap-stop` when it stops; `dap-input` with the input
 * the module hears from its first frame. Events rather than a ViewContext method, because the hosts (a card, a patch
 * window) hold the view's root and not its binding's internals, and a view that ignores them costs nothing. */
export interface PlayDetail { context: { readonly currentTime: number }; start: number }
export interface InputDetail { channels: readonly Float32Array[]; sampleRate: number }
export const announcePlay = (root: Element, detail: PlayDetail) => root.dispatchEvent(new CustomEvent('dap-play', { detail }));
export const announceStop = (root: Element) => root.dispatchEvent(new CustomEvent('dap-stop'));
export const announceInput = (root: Element, detail: InputDetail) => root.dispatchEvent(new CustomEvent('dap-input', { detail }));
/** What a view asks of its host, the other way: `dap-reset` clears its module's state (a reverb's Clear button), as
 * Control.reset does; a host that plays the module answers it, one that does not ignores it. */
export const RESET_EVENT = 'dap-reset';
export const requestReset = (root: Element) => root.dispatchEvent(new CustomEvent(RESET_EVENT, { bubbles: true }));

/** Where a view's controls go. */
export interface ModuleHost {
  /** A parameter's control changed. */
  set(name: string, value: number): void;
  /** An event button: its value on press, 0 when a held button is released. */
  send(name: string, value: number): void;
  /** A control of the host's own (data-site, such as the crossover's band levels) changed. */
  site?(): void;
}

export interface ModuleViewBinding {
  /** The parameter values the controls show now (not the host's own controls, not the buffer size). */
  params(): Record<string, number>;
  /** Moves a parameter's knob as a turn would: the knob fires its change, which reaches the host. */
  setKnob(name: string, value: unknown): void;
  /** Sets any parameter's control (a knob, a select, a switch) as the user would: the host hears the change. */
  setValue(name: string, value: number): void;
  /** Redraws what depends on the parameters: the pads and the controls shown for one value of another. */
  refresh(): void;
  /** Shows the controls group titled `title` of a view with tabs (data-band-select) and hides the other tabs' groups. */
  select(title: string): void;
  /** Binds a module's own figures loaded after the view (its view file's `bind`) and draws them at the parameters. */
  attach(pad: NonNullable<BindOptions['pad']>): void;
}

/** What a module's own binder gets besides the root and the setter. */
export interface ViewContext {
  /** Shows a tabbed group of controls (an EQ's band whose handle moved). */
  select(title: string): void;
  /** The parameter values the controls show now. */
  params(): Record<string, number>;
}

export interface BindOptions {
  /** A module's own figures (its view file's `bind`: the formant filter's vowel pad, an EQ's chart). */
  pad?: (root: HTMLElement, set: SetParam, view: ViewContext) => (params: Record<string, number>) => void;
}

/** defuss-shadcn's runtime, which draws the knobs (a peer of the views). */
const shadcn = () => (globalThis as { df$?: { shadcn?: { knob?: { value(el: Element, v: number): void } } } }).df$?.shadcn;

const value = (input: HTMLInputElement | HTMLSelectElement) =>
  input instanceof HTMLInputElement && input.type === 'checkbox' ? Number(input.checked) : Number(input.value);

export function bindModuleView(root: HTMLElement, host: ModuleHost, options: BindOptions = {}): ModuleViewBinding {
  const pads: ((params: Record<string, number>) => void)[] = [];
  const conditional = [...root.querySelectorAll<HTMLElement>('[data-when]')];
  const binding: ModuleViewBinding = {
    params() {
      const out: Record<string, number> = {};
      for (const input of root.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-param]'))
        // a sequence's inputs (data-sequence: the custom shape's index, x and y) mean something only in their order
        if (!input.closest('[data-capacity], [data-site], [data-sequence]')) out[input.dataset.param!] = value(input);
      return out;
    },
    setKnob(name, v) {
      const input = root.querySelector<HTMLInputElement>(`[data-param="${name}"]`);
      if (!input || typeof v !== 'number' || !Number.isFinite(v)) return;
      const knob = input.closest<HTMLElement & { api?: unknown }>('.knob');
      if (!knob) return;
      // A knob defuss-shadcn has not started yet (it starts knobs from a MutationObserver, after the code that made
      // the view, such as a patch window restoring its saved values) has no API, and its value() drops the value;
      // the knob starts from its input's value, so that is where the value goes (VERIFIED: e2e/docs.ts reloads a
      // patch's knob values, 2026-12-12).
      if (knob.api) shadcn()?.knob?.value(knob, v);
      else input.value = String(v);
    },
    setValue(name, v) {
      const input = root.querySelector<HTMLInputElement | HTMLSelectElement>(`[data-param="${name}"]`);
      if (!input || !Number.isFinite(v)) return;
      if (input.closest('.knob')) return binding.setKnob(name, v);
      if (input instanceof HTMLInputElement && input.type === 'checkbox') input.checked = v !== 0;
      else input.value = String(v);
      input.dispatchEvent(new Event(input.type === 'checkbox' || input.tagName === 'SELECT' ? 'change' : 'input'));
    },
    select(title) {
      const tabs = [...root.querySelectorAll('[data-band-select] .toggle')], titles = new Set(tabs.map((t) => t.getAttribute('value')));
      for (const t of tabs) { const on = t.getAttribute('value') === title; t.setAttribute('aria-pressed', String(on)); t.setAttribute('tabindex', on ? '0' : '-1'); }
      for (const f of root.querySelectorAll<HTMLElement>('fieldset[data-group]')) if (titles.has(f.dataset.group!)) f.hidden = f.dataset.group !== title;
    },
    attach(pad) {
      pads.push(pad(root, set, { select: (title) => binding.select(title), params: () => binding.params() }));
      binding.refresh();
    },
    refresh() {
      const p = binding.params();
      for (const pad of pads) pad(p);
      for (const c of conditional) { const [name, v] = c.dataset.when!.split('='); c.hidden = p[name!] !== Number(v); }
    },
  };
  for (const input of root.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-param]')) {
    const knob = input.closest('.knob');
    // a host's own control (data-site) never reaches the module
    const changed = () => {
      if (input.closest('[data-site]')) host.site?.();
      else { host.set(input.dataset.param!, value(input)); binding.refresh(); }
    };
    if (knob) knob.addEventListener('knob-change', changed);
    else input.addEventListener(input.type === 'checkbox' || input.tagName === 'SELECT' ? 'change' : 'input', changed);
  }
  for (const button of root.querySelectorAll<HTMLButtonElement>('[data-event]')) {
    const send = (v: number) => host.send(button.dataset.event!, v);
    if (button.hasAttribute('data-hold')) {
      const up = () => { if (button.getAttribute('aria-pressed') === 'true') { button.setAttribute('aria-pressed', 'false'); send(0); } };
      button.setAttribute('aria-pressed', 'false');
      button.addEventListener('pointerdown', (e) => { try { button.setPointerCapture(e.pointerId); } catch { /* a synthetic pointer */ } button.setAttribute('aria-pressed', 'true'); send(Number(button.dataset.value)); });
      button.addEventListener('pointerup', up);
      button.addEventListener('pointercancel', up);
      button.addEventListener('keydown', (e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { button.setAttribute('aria-pressed', 'true'); send(1); } });
      button.addEventListener('keyup', (e) => { if (e.key === ' ' || e.key === 'Enter') up(); });
    } else button.addEventListener('click', () => send(Number(button.dataset.value)));
  }
  // the pads set their knobs; the step gate's step knobs hide behind its grid
  const set: SetParam = (name, v) => binding.setKnob(name, v);
  if (root.querySelector('[data-steps]')) {
    pads.push(bindSteps(root, set));
    for (const f of root.querySelectorAll<HTMLElement>('fieldset[data-group="Steps"]')) f.hidden = true;
  }
  // The tabbed views edit one group at a time. The view owns its single-choice groups' state: defuss-shadcn's
  // toggle-group, whose click handler runs after the button's, unpresses a button already pressed, so the click stops
  // at the button (found 2026-12-07; e2e/docs.ts clicks the equalizer's tabs and requires the clicked one pressed).
  const tabs = [...root.querySelectorAll<HTMLButtonElement>('[data-band-select] .toggle')];
  for (const t of tabs) t.addEventListener('click', (e) => { e.stopPropagation(); binding.select(t.value); });
  if (tabs[0]) binding.select(tabs[0].value);
  if (options.pad) pads.push(options.pad(root, set, { select: (title) => binding.select(title), params: () => binding.params() }));
  binding.refresh();
  return binding;
}
