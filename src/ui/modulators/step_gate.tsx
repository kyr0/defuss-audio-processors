/** @jsxImportSource defuss */
/** The step gate's view (moved from site/catalog.ts on 2026-12-09): the step grid (pads.tsx), which bind.ts binds to
 * the step knobs it hides. VERIFIED: e2e/docs.ts toggles a step on its card. */
import { stepGate } from '../../modulators/step_gate.ts';
import { Steps } from '../pads.tsx';

export const processor = stepGate;
export const Figures = () => <Steps count={16} />;
