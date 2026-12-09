/** The sallen_key_filter view: the Vital filter view (vital.tsx). VERIFIED: e2e/docs.ts drags its handle on its card. */
import { sallenKeyFilter } from '../../filters/sallen_key_filter.ts';
import type { SetParam } from '../pads.tsx';
import { bindVital } from './vital.tsx';

export const processor = sallenKeyFilter;
export { Figures } from './vital.tsx';
export const bind = (root: HTMLElement, set: SetParam) => bindVital(root, set, sallenKeyFilter);
