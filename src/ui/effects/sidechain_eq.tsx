/** The sidechain EQ's view: the dynamic EQ's (dynamic_eq.tsx), its detector hearing the key. VERIFIED: e2e/docs.ts
 * runs its card. */
import { sidechainEq } from '../../effects/sidechain_eq.ts';

export const processor = sidechainEq;
export { Figures, bind } from './dynamic_eq.tsx';
