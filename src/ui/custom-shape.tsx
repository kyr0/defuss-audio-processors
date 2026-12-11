/** @jsxImportSource defuss */
/** A module's custom shape drawn in a curve editor (plans/01-existing-processors-20261210-bfd26955.md A2,
 * src/ui/curve-editor.tsx), for the views of the modules that take one by customShape's events: volume_shaper and
 * synth_lfo. Every completed edit becomes the module's custom shape (curveShape, then its customShape's events, in
 * order, through the hidden inputs of data-sequence) and selects it; a host that starts the module replays the same
 * events (bind.ts sequenceOf), and so can the view's preview. The curve is a view option (data-option curve), so a
 * saved patch keeps it and its window restores it.
 * Why the events go through hidden inputs rather than knobs: the custom shape's index, x and y mean something only in
 * their order, so they are sent as the sequence they are and left out of the view's parameters.
 * VERIFIED: tests/ui/curve-editor.test.ts (both views); e2e/docs.ts edits the curve on the volume shaper's card and the
 * LFO's. */
import { checkCurve, curveShape, type Curve } from '../curve.ts';
import type { ParamEvent } from '../spec.ts';
import { bindCurveEditor, CurveEditor } from './curve-editor.tsx';
import type { SetParam } from './pads.tsx';

const SEQUENCE = ['customPoints', 'customIndex', 'customX', 'customY', 'customPower', 'customSmooth'];

/** The editor, its caption and the hidden inputs the custom shape is sent through. */
export const CustomShape = ({ label, caption }: { label: string; caption: string }) => (
  <figure class="dap-curve">
    <CurveEditor label={label} />
    <figcaption>{caption}</figcaption>
    <div hidden data-sequence>{SEQUENCE.map((name) => <input type="hidden" data-param={name} value="0" />)}</div>
    <input type="hidden" data-option="curve" value="" />
  </figure>
);

type CustomShapeEvents = (points: readonly { x: number; y: number; power?: number }[], frame?: number, smooth?: boolean) => ParamEvent[];

/** Binds the `CustomShape` in `root`, starting from `start`; `customShape` is the module's own. Returns the events of
 * the curve as it is now, for a preview. */
export function bindCustomShape(root: HTMLElement, set: SetParam, customShape: CustomShapeEvents, start: Curve): () => ParamEvent[] {
  let curve = start;
  const events = (c: Curve) => {
    const { points, smooth } = curveShape(c);
    return customShape(points, 0, smooth);
  };
  /** A parameter set as the user would: a knob through `set`, the shape select and the hidden inputs by their event. */
  const put = (name: string, value: number) => {
    const input = root.querySelector<HTMLInputElement | HTMLSelectElement>(`[data-param="${name}"]`);
    if (!input) return;
    if (input.closest('.knob')) return set(name, value);
    input.value = String(value);
    input.dispatchEvent(new Event(input.tagName === 'SELECT' ? 'change' : 'input'));
  };
  const editor = root.querySelector<HTMLElement>('[data-curve-editor]'), sequence = root.querySelector<HTMLElement>('[data-sequence]');
  const saved = root.querySelector<HTMLInputElement>('[data-option="curve"]');
  /** Keeps `c` for a host's start and a saved patch. */
  const keep = (c: Curve) => {
    curve = c;
    if (sequence) sequence.dataset.events = JSON.stringify(events(c).map(({ param, value }) => ({ param, value })));
    if (saved) saved.value = JSON.stringify(c);
  };
  const binding = editor ? bindCurveEditor(editor, curve, (c) => {
    keep(c);
    for (const e of events(c)) put(e.param, e.value);
  }) : null;
  // a saved patch's curve, restored into the option when its window opens
  saved?.addEventListener('dap-restore', () => {
    try {
      const c = checkCurve(JSON.parse(saved.value) as Curve);
      binding?.set(c);
      keep(c);
    } catch { /* not a curve: the editor keeps its own */ }
  });
  return () => events(curve);
}
