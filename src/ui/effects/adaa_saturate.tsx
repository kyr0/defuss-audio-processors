/** @jsxImportSource defuss */
/** The saturator's view (plans/2026-12-08_21-49_hero-rig-workflow.md P1): its transfer curve, output against input
 * from -1.5 to 1.5, measured from held levels rendered through the module (transfer.ts) at the current settings, so
 * every setting shows as the module applies it.
 * VERIFIED: tests/site/transfer.test.ts checks the measurement; e2e/docs.ts runs the card, which shows this view. */
import { adaaSaturate } from '../../effects/adaa_saturate.ts';
import { Raw } from '../module-view.tsx';
import { drawTransfer, measureTransfer, transferMarkup } from '../transfer.ts';
import type { SetParam } from '../pads.tsx';

export const processor = adaaSaturate;

/** The rate the curve is measured at; the curve does not depend on it beyond the oversampling's filters. */
const RATE = 48_000;

export const Figures = () => (
  <figure class="dap-curve dap-transfer-figure">
    <Raw html={transferMarkup('Transfer curve')} />
    <figcaption>Output against input from -1.5 to 1.5, full scale marked, the straight line dashed: the module's curve at its settings, measured from held levels</figcaption>
  </figure>
);

/** The returned update measures the curve again once the parameters rest for 60 ms; only the latest one draws. */
export function bind(root: HTMLElement, _set: SetParam): (params: Record<string, number>) => void {
  const svg = root.querySelector<SVGSVGElement>('svg.dap-transfer');
  let timer = 0, ticket = 0;
  return (p) => {
    if (!svg) return;
    clearTimeout(timer);
    const mine = ++ticket;
    timer = setTimeout(async () => {
      const curve = await measureTransfer(adaaSaturate, p, RATE);
      if (mine === ticket) drawTransfer(svg, curve);
    }, 60) as unknown as number;
  };
}
