/** @jsxImportSource defuss */
/** The clipper's view (moved from site/catalog.ts on 2026-12-09): its transfer curve, measured from held levels
 * through the module (transfer.ts). VERIFIED: tests/site/transfer.test.ts; e2e/docs.ts runs its card. */
import { clipper } from '../../effects/clipper.ts';
import { transferCurve } from '../charts.ts';
import { Raw } from '../module-view.tsx';
import { transferMarkup } from '../transfer.ts';

export const processor = clipper;
export const Figures = () => (
  <figure class="dap-curve dap-transfer-figure">
    <Raw html={transferMarkup('Transfer curve')} />
    <figcaption>Output against input from -1.5 to 1.5, full scale marked, the straight line dashed: the module's curve at its settings, measured from held levels</figcaption>
  </figure>
);
export const bind = (root: HTMLElement) => transferCurve(root, clipper);
