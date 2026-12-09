/** @jsxImportSource defuss */
/** The peak meter's view (moved from site/catalog.ts on 2026-12-09): a tacho per channel, which the host sets from
 * the module's readings. VERIFIED: e2e/docs.ts runs its card. */
import { peakMeter } from '../../utilities/peak_meter.ts';
import { Vu } from '../tacho.tsx';

export const processor = peakMeter;
export const Figures = () => <div class="dap-tachos"><Vu name="peakL" title="Peak L" /><Vu name="peakR" title="Peak R" /></div>;
