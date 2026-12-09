/** The phaser_filter view: the Vital filter view (vital.tsx), its cutoff a MIDI note. VERIFIED: e2e/docs.ts drags its handle on its card. */
import { phaserFilter } from '../../filters/phaser_filter.ts';
import type { SetParam } from '../pads.tsx';
import { bindVital } from './vital.tsx';

export const processor = phaserFilter;
export { Figures } from './vital.tsx';
export const bind = (root: HTMLElement, set: SetParam) => bindVital(root, set, phaserFilter, true);
