/** @jsxImportSource defuss */
/** The sung-notes tool's view: a tuner for the last note (moved from site/catalog.ts on 2026-12-09). Its host is site/tool-card.ts, which runs the tool and writes
 * the readouts. VERIFIED: e2e/docs.ts runs its card. */
import { SungNotes } from '../../analysis/sung_notes.ts';
import { Tacho } from '../tacho.tsx';

export const tool = SungNotes;
export const Figures = () => <div class="dap-tachos"><Tacho name="tuner" title="-" attrs={{ 'data-format': 'signed', 'data-ticks': '25', 'data-minor': '4', 'data-sweep': '120' }} meter={{ min: '-50', max: '50', low: '-5', high: '5', optimum: '0', value: '0' }} caption="last note" /></div>;
