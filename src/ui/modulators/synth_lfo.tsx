/** @jsxImportSource defuss */
/** The synth_lfo view: its custom shape drawn in a curve editor (src/ui/custom-shape.tsx, plans/01 A2), above the first
 * two seconds of its output after a note starts, both channels, rendered through the module (every 24th sample drawn;
 * moved from site/catalog.ts and site/processor-card.ts on 2026-12-09), which plays the custom shape's events while it
 * is selected. The editor starts from the factory triangle.
 * VERIFIED: e2e/docs.ts runs its card and edits the curve; tests/ui/curve-editor.test.ts edits it. */
import { customShape, synthLfo } from '../../modulators/synth_lfo.ts';
import type { ViewContext } from '../bind.ts';
import { RATE, shape } from '../charts.ts';
import { factoryShape } from '../curve-edit.ts';
import { bindCustomShape, CustomShape } from '../custom-shape.tsx';
import type { SetParam } from '../pads.tsx';

export const processor = synthLfo;
export const Figures = () => (
  <div class="dap-shaper">
    <CustomShape label="Custom shape" caption="The custom shape over one cycle of the LFO, from 0 to 1. An edit selects it" />
    <figure class="dap-curve">
      <canvas class="dap-shape" data-shape aria-hidden="true"></canvas>
      <figcaption>The first two seconds of the output after a note starts, both channels, rendered at the current settings</figcaption>
    </figure>
  </div>
);
export const bind = (root: HTMLElement, set: SetParam, _view?: ViewContext) => {
  const events = bindCustomShape(root, set, customShape, factoryShape('triangle'));
  return shape(root, async (p) => {
    const out = await synthLfo.render({ sampleRate: RATE, frames: 2 * RATE, params: p, events: [...(p.shape === 6 ? events() : []), { frame: 0, param: 'gate', value: 1 }] });
    const lines = out.map((c) => c.filter((_, i) => i % 24 === 0));
    return { lines, lo: Math.min(0, ...lines.map((l) => Math.min(...l))), hi: Math.max(1, ...lines.map((l) => Math.max(...l))), names: ['left', 'right'] };
  });
};
