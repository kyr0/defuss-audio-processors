/** @jsxImportSource defuss */
/** The reverb's view (plans/2026-12-08_21-49_hero-rig-workflow.md P1): its input filter (low and high cut) and its
 * damping shelves on one filter chart, drawn as standard filters (their settings and shapes, not the reverb's
 * response); dragging a handle sets the knobs, turning a knob moves the handle.
 * VERIFIED: e2e/docs.ts runs the reverb card, which shows this view; the P1 migration check rendered it equal to the
 * card's figure before the move. */
import { reverb } from '../../effects/reverb.ts';
import type { SetParam } from '../pads.tsx';
import { hzNote, noteHz } from '../units.ts';

export const processor = reverb;

interface Band { id: string; label?: string; type?: string; frequency: number; gain?: number; Q?: number; slope?: number }
/** defuss-shadcn's envelope runtime, which draws the chart (a peer of the views). */
const envelope = () => (globalThis as { df$?: { shadcn?: { envelope?: { params(el: Element, p: object): void } } } }).df$?.shadcn?.envelope;

/** The chart's bands at the parameters (cutoffs as MIDI notes, as the module takes them). */
const bands = (p: Readonly<Record<string, number>>): Band[] => [
  { id: 'preLow', label: 'Low cut', type: 'highpass', frequency: noteHz(p.preLowCutoff!), Q: 0, slope: 12 },
  { id: 'preHigh', label: 'High cut', type: 'lowpass', frequency: noteHz(p.preHighCutoff!), Q: 0, slope: 12 },
  { id: 'low', label: 'Low damping', type: 'lowshelf', frequency: noteHz(p.lowCutoff!), gain: p.lowGain },
  { id: 'high', label: 'High damping', type: 'highshelf', frequency: noteHz(p.highCutoff!), gain: p.highGain },
];

/** The chart before the first parameters reach it. */
const START: Band[] = [
  { id: 'preLow', label: 'Low cut', type: 'highpass', frequency: 20, Q: 0, slope: 12 }, { id: 'preHigh', label: 'High cut', type: 'lowpass', frequency: 16000, Q: 0, slope: 12 },
  { id: 'low', label: 'Low damping', type: 'lowshelf', frequency: 20, gain: 0 }, { id: 'high', label: 'High damping', type: 'highshelf', frequency: 6000, gain: -1 },
];

export const Figures = ({ id }: { id: string }) => (
  <figure class="dap-curve">
    <div class="envelope" id={`env-${id}`} data-kind="filter" data-size="sm" aria-label="Reverb filters">
      <script type="application/json" class="envelope-source">{JSON.stringify({ bands: START })}</script>
    </div>
    <figcaption>The input filter (low and high cut) and the damping shelves, drawn as standard filters: their settings and shapes, not the reverb's response; drag them</figcaption>
  </figure>
);

/** A dragged handle sets its knobs; the returned update moves the handles to the parameters. */
export function bind(root: HTMLElement, set: SetParam): (params: Record<string, number>) => void {
  const chart = root.querySelector<HTMLElement>('.envelope[data-kind="filter"]');
  chart?.addEventListener('envelope-change', (e) => {
    const d = (e as CustomEvent<{ handle: string | null; params: { bands?: Band[] } }>).detail;
    if (d.handle === null) return;
    for (const b of d.params.bands ?? []) {
      if (b.id === 'preLow') set('preLowCutoff', hzNote(b.frequency));
      if (b.id === 'preHigh') set('preHighCutoff', hzNote(b.frequency));
      if ((b.id === 'low' || b.id === 'high') && b.gain !== undefined) { set(`${b.id}Cutoff`, hzNote(b.frequency)); set(`${b.id}Gain`, b.gain); }
    }
  });
  return (p) => { if (chart) envelope()?.params(chart, { bands: bands(p) }); };
}
