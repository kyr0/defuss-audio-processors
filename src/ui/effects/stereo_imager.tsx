/** @jsxImportSource defuss */
/** The stereo imager's view (moved from site/catalog.ts on 2026-12-09): the stereo field the host draws while it
 * plays (site/stereo-field.ts), the input above the output. VERIFIED: e2e/docs.ts finds the field drawn on its card. */
import { stereoImager } from '../../effects/stereo_imager.ts';

export const processor = stereoImager;
export const Figures = () => (
  <figure class="dap-curve">
    <canvas class="dap-shape dap-field-view" data-stereo-field aria-hidden="true"></canvas>
    <figcaption>The stereo field while it plays, the input above the output: where the energy sits, each sample at its direction on a polar vectorscope. Mono is a line at C, a hard-panned sound sits at L or R, and beyond them the sound is out of phase; widening spreads it out</figcaption>
  </figure>
);
