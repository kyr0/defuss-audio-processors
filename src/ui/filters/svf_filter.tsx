/** The svf_filter view: the Vital filter view (vital.tsx). VERIFIED: e2e/docs.ts drags its handle on its card. */
import { svfFilter } from '../../filters/svf_filter.ts';
import type { SetParam } from '../pads.tsx';
import { bindVital } from './vital.tsx';

export const processor = svfFilter;
export { Figures } from './vital.tsx';
export const bind = (root: HTMLElement, set: SetParam) => bindVital(root, set, svfFilter);
