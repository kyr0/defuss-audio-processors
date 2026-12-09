/** The frequency_shifter view: its controls only, from its spec (controls.tsx); the module has no figure of its own.
 * VERIFIED: e2e/docs.ts runs its card. */
import { frequencyShifter } from '../../effects/frequency_shifter.ts';

export const processor = frequencyShifter;
