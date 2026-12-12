/** @jsxImportSource defuss */
/** defuss-reverb's view: the package's own figures (defuss-reverb/ui, its DAP entry), in this package's card and
 * window above the knobs: the frequency panel (decay shape, pre and post EQ, the wet filter, with handles), the space
 * panel (the pad over early reflections, diffusion and dispersion, and the mode) and the tail actions (Freeze,
 * Clear). A handle or button sets its controls, a control moves the figures. Its styles are the package's
 * (defuss-reverb/ui/style.css), which the page loads.
 * A preset recalls a whole program in the module but the tempo, bypass and Gain compensation (defuss-reverb's
 * engine), so the controls take the program's values when the preset changes; writing a value the module already has
 * changes nothing (VERIFIED: tests/effects/defuss_reverb.test.ts renders a preset alone and with its every value
 * bit-identically). Clear asks the host to reset the module (bind.ts RESET_EVENT).
 * VERIFIED: e2e/docs.ts renders its card and opens its window in the patch editor. */
import { getPreset } from 'defuss-reverb/programs';
import { bind as bindReverb, Figures as ReverbFigures } from 'defuss-reverb/ui';
import { defussReverb } from '../../effects/defuss_reverb.ts';
import { requestReset } from '../bind.ts';
import type { SetParam } from '../pads.tsx';

export const processor = defussReverb;

/** What a program's recall leaves as it was (defuss-reverb's Engine.set for the preset). */
const KEPT: ReadonlySet<string> = new Set(['preset', 'tempo', 'bypass', 'gainMatch']);

// the package renders with its own copy of defuss; its nodes are the same plain objects this package renders
export const Figures = ({ id }: { id: string }) => ReverbFigures({ id }) as JSX.Element;

export function bind(root: HTMLElement, set: SetParam): (params: Record<string, number>) => void {
  // a value the figures set: a knob through the host's set, a select or switch (the mode, Freeze) by its input
  const send = (name: string, value: number) => {
    const input = root.querySelector<HTMLInputElement | HTMLSelectElement>(`[data-param="${name}"]`);
    if (!input || !Number.isFinite(value)) return;
    if (input.closest('.knob')) return set(name, value);
    const box = input instanceof HTMLInputElement && input.type === 'checkbox';
    if (box) input.checked = value !== 0;
    else input.value = String(value);
    input.dispatchEvent(new Event(box || input.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  };
  root.addEventListener('reverb-reset', (e) => { e.stopPropagation(); requestReset(root); });
  const update = bindReverb(root, send);
  let preset: number | undefined;
  return (params) => {
    const now = params.preset;
    const recalled = preset !== undefined && now !== undefined && now !== preset;
    preset = now;
    // each value written refreshes the view with the newer values, so this call's are stale after one
    const changed = recalled ? Object.entries(getPreset(now)).filter(([name, value]) => !KEPT.has(name) && params[name] !== value) : [];
    for (const [name, value] of changed) send(name, value);
    if (!changed.length) update(params);
  };
}
