/** A module view's behaviour (plans/2026-12-08_21-49_hero-rig-workflow.md P1, taken from site/processor-card.ts on
 * 2026-12-08): its controls report to a host, which plays the module somewhere (a card's own session, a node of the
 * hero's rig). The view keeps no state of its own: the controls are the parameters' single source, and `params()`
 * reads them back.
 * Why a host rather than the card's methods: the same view runs in a card and in a rig window, which play the module in
 * different graphs; the host is the one thing that differs.
 * VERIFIED: e2e/docs.ts turns knobs, presses Gate and Note on, toggles a step and moves the vowel on the cards, which
 * bind through this. */
import { bindSteps, type SetParam } from './pads.tsx';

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
}

export interface BindOptions {
  /** A module's own pad (its view file's `bind`, such as the formant filter's vowel pad). */
  pad?: (root: HTMLElement, set: SetParam) => (params: Record<string, number>) => void;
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
        if (!input.closest('[data-capacity], [data-site]')) out[input.dataset.param!] = value(input);
      return out;
    },
    setKnob(name, v) {
      const input = root.querySelector<HTMLInputElement>(`[data-param="${name}"]`);
      if (!input || typeof v !== 'number' || !Number.isFinite(v)) return;
      const knob = input.closest('.knob');
      if (knob) shadcn()?.knob?.value(knob, v);
    },
    setValue(name, v) {
      const input = root.querySelector<HTMLInputElement | HTMLSelectElement>(`[data-param="${name}"]`);
      if (!input || !Number.isFinite(v)) return;
      if (input.closest('.knob')) return binding.setKnob(name, v);
      if (input instanceof HTMLInputElement && input.type === 'checkbox') input.checked = v !== 0;
      else input.value = String(v);
      input.dispatchEvent(new Event(input.type === 'checkbox' || input.tagName === 'SELECT' ? 'change' : 'input'));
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
  if (options.pad) pads.push(options.pad(root, set));
  binding.refresh();
  return binding;
}
