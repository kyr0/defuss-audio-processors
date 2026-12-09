/** @jsxImportSource defuss */
/** The chord tool's view: its engine (fusion by default), simple chords (on: a seventh or a ninth reads as its triad), the level below which a gesture is silence, and the window (moved from site/catalog.ts on 2026-12-09). Its host is site/tool-card.ts, which runs the tool and writes
 * the readouts. VERIFIED: e2e/docs.ts runs its card. */
import { rankAudio } from '../../analysis/chords.ts';
import { OptionKnob, OptionSelect, OptionSwitch } from '../options.tsx';

export const tool = rankAudio;
export const Controls = ({ id }: { id: string }) => [
  <OptionSelect id={id} name="engine" title="engine" options={[['basic-pitch', 'Basic Pitch'], ['fusion', 'fusion'], ['nnls', 'NNLS'], ['chroma', 'chroma']]} selected="fusion" />,
  <OptionSwitch id={id} name="simple" label="simple chords" title="Rank base forms only: a seventh or a ninth chord reads as its triad" checked />,
  <OptionSelect id={id} name="level" title="min level" options={['-60', '-50', '-40', '-30'].map((v) => [v, `${v} dBFS`] as const)} selected="-50" />,
  <OptionKnob id={id} name="window" label="window" format="time" min={0.6} max={4.8} step={0.2} value={2.4} text="2.4 s" />,
];
