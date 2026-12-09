/** The stutter view: its controls only, from its spec (controls.tsx); the module has no figure of its own.
 * VERIFIED: e2e/docs.ts runs its card. */
import { stutter } from '../../effects/stutter.ts';

export const processor = stutter;
