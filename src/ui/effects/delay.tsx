/** The delay view: its controls only, from its spec (controls.tsx); the module has no figure of its own.
 * VERIFIED: e2e/docs.ts runs its card. */
import { delay } from '../../effects/delay.ts';

export const processor = delay;
