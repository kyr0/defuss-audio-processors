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
/** Note lengths of the `tempo` values in whole notes (src/modulators/tempo.ts TEMPO_NOTES; freeze stops the cycle). */
const NOTE = [0, 32, 16, 8, 4, 2, 1, 1 / 2, 1 / 4, 1 / 8, 1 / 16, 1 / 32, 1 / 64];
/** The LFO's rate in Hz by its sync (c/modulators/synth_lfo.h): time, tempo (a note of `tempo` per cycle at bpm), dotted
 * (2/3 of it), triplet (3/2), keytrack (the frequency of MIDI `note`). */
const hz = (p: Record<string, number>) => {
  const sync = Math.round(p.sync ?? 1), length = NOTE[Math.round(p.tempo ?? 7)] ?? 1;
  if (sync === 0) return p.frequency ?? 2;
  if (sync === 4) return 440 * 2 ** (((p.note ?? 60) - 69) / 12);
  const tempo = length ? (p.bpm ?? 120) / 60 / (4 * length) : 0;
  return tempo * (sync === 2 ? 2 / 3 : sync === 3 ? 3 / 2 : 1);
};
/** Free-running modes (trigger, sync) only: the envelope modes wait for a gate. */
const phase = (seconds: number, p: Record<string, number>) => (Math.round(p.mode ?? 0) <= 1 ? seconds * hz(p) + (p.phase ?? 0) : null);

export const bind = (root: HTMLElement, set: SetParam, view?: ViewContext) => {
  const events = bindCustomShape(root, set, customShape, factoryShape('triangle'), view, { phase });
  return shape(root, async (p) => {
    const out = await synthLfo.render({ sampleRate: RATE, frames: 2 * RATE, params: p, events: [...(p.shape === 6 ? events() : []), { frame: 0, param: 'gate', value: 1 }] });
    const lines = out.map((c) => c.filter((_, i) => i % 24 === 0));
    return { lines, lo: Math.min(0, ...lines.map((l) => Math.min(...l))), hi: Math.max(1, ...lines.map((l) => Math.max(...l))), names: ['left', 'right'] };
  });
};
