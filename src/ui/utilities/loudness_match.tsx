/** The loudness_match view: its controls only, from its spec (controls.tsx); the module has no figure of its own.
 * VERIFIED: e2e/docs.ts runs its card. */
import { loudnessMatch } from '../../utilities/loudness_match.ts';

export const processor = loudnessMatch;
