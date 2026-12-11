/** @jsxImportSource defuss */
/** The volume shaper's view: its custom shape drawn in a curve editor (plans/01-existing-processors-20261210-bfd26955.md
 * A2, src/ui/curve-editor.tsx), above two cycles of its gain rendered through the module (moved from site/catalog.ts and
 * site/processor-card.ts on 2026-12-09). Every completed edit becomes the module's custom shape (curveShape, then
 * customShape's events, in order, through the hidden inputs of data-sequence) and selects it; the gain preview then
 * plays the same events, and so does a host that starts the module (sequenceOf). The curve is a view option (data-option
 * curve), so a saved patch keeps it and reopens it. The editor starts from the factory duck.
 * VERIFIED: tests/site/previews.test.ts checks the rendering; e2e/docs.ts runs its card and edits the curve. */
import { checkCurve, curveShape, type Curve } from '../../curve.ts';
import { customShape, volumeShaper } from '../../effects/volume_shaper.ts';
import type { ViewContext } from '../bind.ts';
import { RATE, shape } from '../charts.ts';
import { factoryShape } from '../curve-edit.ts';
import { bindCurveEditor, CurveEditor } from '../curve-editor.tsx';
import type { SetParam } from '../pads.tsx';
import { shaperCurve } from '../previews.ts';

export const processor = volumeShaper;
const SEQUENCE = ['customPoints', 'customIndex', 'customX', 'customY', 'customPower', 'customSmooth'];

export const Figures = () => (
  <div class="dap-shaper">
    <figure class="dap-curve">
      <CurveEditor label="Custom shape" />
      <figcaption>The custom shape over one cycle: 1 is full volume, 0 the floor 1 - depth. An edit selects it</figcaption>
      <div hidden data-sequence>{SEQUENCE.map((name) => <input type="hidden" data-param={name} value="0" />)}</div>
      <input type="hidden" data-option="curve" value="" />
    </figure>
    <figure class="dap-curve">
      <canvas class="dap-shape" data-shape aria-hidden="true"></canvas>
      <figcaption>Two cycles of the gain at the current settings, rendered through the module from a constant input: the level falls to 1 - depth where the curve is low, and edge softens every step</figcaption>
    </figure>
  </div>
);

/** The events that make `curve` the module's custom shape. */
const events = (curve: Curve) => {
  const { points, smooth } = curveShape(curve);
  return customShape(points, 0, smooth);
};

export const bind = (root: HTMLElement, set: SetParam, _view?: ViewContext) => {
  let curve = factoryShape('duck');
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
  return shape(root, async (p) => ({ lines: [await shaperCurve(volumeShaper, p, RATE, 1000, p.shape === 5 ? events(curve) : [])], lo: 0, hi: 1, names: ['gain'] }));
};
