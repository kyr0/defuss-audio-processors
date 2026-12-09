/** The vocoder view: its controls only, from its spec (controls.tsx); the module has no figure of its own.
 * VERIFIED: e2e/docs.ts runs its card. */
import { vocoder } from '../../effects/vocoder.ts';

export const processor = vocoder;
