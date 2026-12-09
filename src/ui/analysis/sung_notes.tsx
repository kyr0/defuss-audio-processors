/** @jsxImportSource defuss */
/** The sung-notes tool's view: a tuner for the last note (moved from site/catalog.ts on 2026-12-09). Its host is site/tool-card.ts, which runs the tool and writes
 * the readouts. VERIFIED: e2e/docs.ts runs its card. */
import { rankNotes } from '../../analysis/chords.ts';
import { SungNotes, type SungNote } from '../../analysis/sung_notes.ts';
import { notes as drawNotes } from '../draw.ts';
import { readout, Tacho } from '../tacho.tsx';
import { noteName, rankingTable, show, type ToolHost, type ToolRun } from './live.ts';

export const tool = SungNotes;
export const Figures = () => <div class="dap-tachos"><Tacho name="tuner" title="-" attrs={{ 'data-format': 'signed', 'data-ticks': '25', 'data-minor': '4', 'data-sweep': '120' }} meter={{ min: '-50', max: '50', low: '-5', high: '5', optimum: '0', value: '0' }} caption="last note" /></div>;
/** Its live analysis (moved from site/tool-card.ts on 2026-12-09): the card's and a patch node's. */
export async function live(h: ToolHost): Promise<ToolRun> {
  const acc = await SungNotes.open({ sampleRate: h.rate }), r = readout(h.root);
  let time = 0, shown = '';
  h.label('live: stable notes of the last 8 s');
  return {
    tick() {
      const block = h.read();
      time += block.length / h.rate;
      if (block.length) acc.push(block);
      const { notes } = acc.current(), recent = notes.filter((n: SungNote) => n.end > time - 8);
      drawNotes(h.canvas, recent.map((n) => ({ ...n, start: n.start - (time - 8), end: n.end - (time - 8) })), 8, 48, 84, null);
      const last = notes.at(-1);
      if (last) r.tune('tuner', 440 * 2 ** ((last.midi + last.cents / 100 - 69) / 12));
      const key = notes.map((n) => n.midi).join(',');
      if (key !== shown && notes.length) {
        shown = key;
        const ranking = rankNotes(notes.slice(-6).map((n) => n.midi), { bass: Math.min(...notes.slice(-6).map((n) => n.midi)) });
        show(h.result, `<p>Notes: ${notes.slice(-12).map((n) => noteName(n.midi)).join(' ')}</p>${rankingTable(ranking.choices)}`);
      }
    },
    stop: () => void acc.finish(),
  };
}
