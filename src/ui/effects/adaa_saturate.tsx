/** @jsxImportSource defuss */
/** The saturator's view (plans/2026-12-08_21-49_hero-rig-workflow.md P1): its transfer curve, output against input
 * from -1.5 to 1.5, measured from held levels rendered through the module (transfer.ts) at the current settings, so
 * every setting shows as the module applies it, and under it the harmonics it adds to a sine (plans/01 A7).
 * VERIFIED: tests/site/transfer.test.ts checks the measurement; tests/ui/views.test.ts the drawing; e2e/docs.ts runs the
 * card, which shows this view. */
import { adaaSaturate } from '../../effects/adaa_saturate.ts';
import { all, harmonicsLine, transferCurve } from '../charts.ts';
import { Raw } from '../module-view.tsx';
import { transferMarkup } from '../transfer.ts';

export const processor = adaaSaturate;

export const Figures = () => (
  <figure class="dap-curve dap-transfer-figure">
    <Raw html={transferMarkup('Transfer curve')} />
    <figcaption>Output against input from -1.5 to 1.5, full scale marked, the straight line dashed: the module's curve at its settings, measured from held levels</figcaption>
    <p class="dap-harmonics" data-harmonics>Harmonics at the settings</p>
  </figure>
);

/** The returned update measures the curve again once the parameters rest for 60 ms; only the latest one draws. */
export const bind = (root: HTMLElement) => all(transferCurve(root, adaaSaturate), harmonicsLine(root, adaaSaturate));
