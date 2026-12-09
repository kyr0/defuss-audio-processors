/** @jsxImportSource defuss */
/** The chord tool's view: its engine (fusion by default), simple chords (on: a seventh or a ninth reads as its triad), the level below which a gesture is silence, and the window (moved from site/catalog.ts on 2026-12-09). Its host is site/tool-card.ts, which runs the tool and writes
 * the readouts. VERIFIED: e2e/docs.ts runs its card. */
import { ChordGesture, rankAudio } from '../../analysis/chords.ts';
import { spectrum } from '../draw.ts';
import { OptionKnob, OptionSelect, OptionSwitch } from '../options.tsx';
import { CHORD_BAND, esc, option, progressMarkup, rankingTable, show, type ToolHost, type ToolRun } from './live.ts';

export const tool = rankAudio;
export const Controls = ({ id }: { id: string }) => [
  <OptionSelect id={id} name="engine" title="engine" options={[['basic-pitch', 'Basic Pitch'], ['fusion', 'fusion'], ['nnls', 'NNLS'], ['chroma', 'chroma']]} selected="fusion" />,
  <OptionSwitch id={id} name="simple" label="simple chords" title="Rank base forms only: a seventh or a ninth chord reads as its triad" checked />,
  <OptionSelect id={id} name="level" title="min level" options={['-60', '-50', '-40', '-30'].map((v) => [v, `${v} dBFS`] as const)} selected="-50" />,
  <OptionKnob id={id} name="window" label="window" format="time" min={0.6} max={4.8} step={0.2} value={2.4} text="2.4 s" />,
];
/** Its live analysis (moved from site/tool-card.ts on 2026-12-09): the card's and a patch node's. */
export async function live(h: ToolHost): Promise<ToolRun> {
  const engine = option(h.root, 'engine') as 'basic-pitch', win = Number(option(h.root, 'window')), simple = option(h.root, 'simple') === '1', minLevel = Number(option(h.root, 'level'));
  let gesture: ChordGesture | null = null, opening: Promise<ChordGesture> | null = null, pushed = 0, history: string[] = [], stopped = false;
  const pending: Float32Array[] = [];
  const open = () => (opening = ChordGesture.open({ sampleRate: h.rate, engine, minLevel, simple }).then((g) => { gesture = g; opening = null; return g; }));
  open();
  h.label(`live: a ranking every ${win} s`);
  return {
    tick() {
      pending.push(h.read());
      spectrum(h.canvas, h.tap, CHORD_BAND);
      if (!gesture || stopped) return;
      for (const b of pending.splice(0)) { gesture.push(b); pushed += b.length; }
      const bar = h.result.querySelector<HTMLProgressElement>('[data-progress]');
      if (bar) bar.value = Math.min(pushed / h.rate, win);
      else show(h.result, progressMarkup(`Detecting chords: listening to the first ${win} s`, 0, win));
      if (pushed >= win * h.rate) {
        const ranking = gesture.finish();
        gesture = null;
        pushed = 0;
        history = [...history.slice(-11), ranking.choices[0]?.chord ?? '-'];
        show(h.result, progressMarkup(`Detecting chords: listening to the next ${win} s`, 0, win)
          + `<div class="dap-pills">${history.map((c, i) => `<span class="badge" data-variant="outline"${i === history.length - 1 ? ' data-current' : ''}>${esc(c)}</span>`).join('')}</div>${rankingTable(ranking.choices, 'status' in ranking ? ranking.status : undefined, minLevel)}`);
        if (!opening) open();
      }
    },
    stop() { stopped = true; if (gesture) gesture.finish(); else void opening?.then((g) => g.finish()); },
  };
}
