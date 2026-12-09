/** The plate view: its controls only, from its spec (controls.tsx); the module has no figure of its own.
 * VERIFIED: e2e/docs.ts runs its card. */
import { plate } from '../../effects/plate.ts';

export const processor = plate;
