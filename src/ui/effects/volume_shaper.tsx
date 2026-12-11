/** @jsxImportSource defuss */
/** The volume shaper's view: its custom shape drawn in a curve editor (src/ui/custom-shape.tsx, plans/01 A2), above two
 * cycles of its gain rendered through the module (moved from site/catalog.ts and site/processor-card.ts on 2026-12-09),
 * which plays the custom shape's events while it is selected. The editor starts from the factory duck; while the card
 * plays, a cursor follows the cycle and the input's level by phase shows behind the curve.
 * VERIFIED: tests/site/previews.test.ts checks the rendering; tests/ui/curve-editor.test.ts and e2e/docs.ts edit the
 * curve. */
import { customShape, volumeShaper } from '../../effects/volume_shaper.ts';
import type { ViewContext } from '../bind.ts';
import { RATE, shape } from '../charts.ts';
import { factoryShape } from '../curve-edit.ts';
import { bindCustomShape, CustomShape } from '../custom-shape.tsx';
import type { SetParam } from '../pads.tsx';
import { SHAPER_BEATS, shaperCurve } from '../previews.ts';

export const processor = volumeShaper;

export const Figures = () => (
  <div class="dap-shaper">
    <CustomShape label="Custom shape" caption="The custom shape over one cycle: 1 is full volume, 0 the floor 1 - depth. An edit selects it" />
    <figure class="dap-curve">
      <canvas class="dap-shape" data-shape aria-hidden="true"></canvas>
      <figcaption>Two cycles of the gain at the current settings, rendered through the module from a constant input: the level falls to 1 - depth where the curve is low, and edge softens every step</figcaption>
    </figure>
  </div>
);

/** The cycle's phase `seconds` after the first frame (position events aside): beats over the division's beats, plus
 * phase; the curve is read at that phase (c/effects/volume_shaper.h). */
const phase = (seconds: number, p: Record<string, number>) => (seconds * (p.bpm ?? 128)) / 60 / (SHAPER_BEATS[Math.round(p.division ?? 2)] ?? 1) + (p.phase ?? 0);

export const bind = (root: HTMLElement, set: SetParam, view?: ViewContext) => {
  const events = bindCustomShape(root, set, customShape, factoryShape('duck'), view, { phase, ghost: true });
  return shape(root, async (p) => ({ lines: [await shaperCurve(volumeShaper, p, RATE, 1000, p.shape === 5 ? events() : [])], lo: 0, hi: 1, names: ['gain'] }));
};
