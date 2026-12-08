/** @jsxImportSource defuss */
/** The mixer's view (plans/2026-12-08_21-49_hero-rig-workflow.md P1): its controls only, the slot modes, the mode and
 * the levels; a host that feeds the slots says what they hold (the docs card's hint, the rig's cables).
 * VERIFIED: e2e/docs.ts renders and runs the mixer card with this module's controls. */
import { mixer } from '../../utilities/mixer.ts';

export const processor = mixer;
