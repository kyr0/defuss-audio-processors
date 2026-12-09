/** The upsampler view: its controls only, from its spec (controls.tsx); the module has no figure of its own.
 * VERIFIED: e2e/docs.ts runs its card. */
import { upsampler } from '../../filters/upsampler.ts';

export const processor = upsampler;
