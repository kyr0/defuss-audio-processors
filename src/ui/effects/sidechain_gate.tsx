/** @jsxImportSource defuss */
/** The keyed gate's view: its controls and the level change the host measures, as the gate's (plans/01 A5).
 * VERIFIED: e2e/docs.ts runs its card, the keys gated by the groove. */
import { sidechainGate } from '../../effects/sidechain_gate.ts';
import { LevelChange } from '../tacho.tsx';

export const processor = sidechainGate;
export const Figures = () => <LevelChange />;
