/** The chorus view: its controls only, from its spec (controls.tsx); the module has no figure of its own.
 * VERIFIED: e2e/docs.ts runs its card. */
import { chorus } from '../../effects/chorus.ts';

export const processor = chorus;
