/** @jsxImportSource defuss */
/** The gate's view: its controls and the level change the host measures (moved from site/catalog.ts on 2026-12-09).
 * VERIFIED: e2e/docs.ts measures the gate closing on the plucks on its card. */
import { gate } from '../../effects/gate.ts';
import { LevelChange } from '../tacho.tsx';

export const processor = gate;
export const Figures = () => <LevelChange />;
