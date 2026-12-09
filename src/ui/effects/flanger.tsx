/** The flanger view: its controls only, from its spec (controls.tsx); the module has no figure of its own.
 * VERIFIED: e2e/docs.ts runs its card. */
import { flanger } from '../../effects/flanger.ts';

export const processor = flanger;
