/** @jsxImportSource defuss */
/** The exciter view: its controls from its spec (controls.tsx), and a line with the harmonics it adds to a 3 kHz sine
 * at the current settings (plans/01 A7: "actual harmonics preview"), measured through the module (charts.ts
 * harmonicsLine), 3 kHz being its default frequency, where it adds them.
 * VERIFIED: e2e/docs.ts runs its card and reads the line. */
import { exciter } from '../../effects/exciter.ts';
import { harmonicsLine } from '../charts.ts';

export const processor = exciter;

export const Figures = () => (
  <figure class="dap-curve">
    <p class="dap-harmonics" data-harmonics>Harmonics at the settings</p>
  </figure>
);

export const bind = (root: HTMLElement) => harmonicsLine(root, exciter, 3000);
