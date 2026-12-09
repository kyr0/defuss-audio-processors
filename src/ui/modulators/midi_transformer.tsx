/** @jsxImportSource defuss */
/** The MIDI transformer's view file (plans/2026-12-09_22-58_midi-producers-transformer.md R2): its controls (the
 * algorithm, then the controls of the one chosen), the last 4 s of its input and output as a piano roll, and the
 * monitor that draws it. It runs on the main thread (src/midi/transform.ts), so it has a spec of controls and no
 * module; parameter cables move its knobs (the repeater's delay, the tuning, the humanizer's ranges).
 * VERIFIED: e2e/docs.ts plays its card and a patch's transformer node. */
import { ALGORITHMS, KEYS, SCALES, TUNING } from '../../midi/transform.ts';
import type { ControlSpec } from '../../spec.ts';
import { MidiMonitor } from '../midi-monitor.ts';

export const spec: ControlSpec = {
  name: 'midi_transformer',
  params: [
    { name: 'algorithm', default: 0, min: 0, max: ALGORITHMS.length - 1, values: [...ALGORITHMS] },
    { name: 'key', default: 0, min: 0, max: 11, values: [...KEYS] },
    { name: 'scale', default: 0, min: 0, max: SCALES.length - 1, values: SCALES.map((s) => s.name) },
    { name: 'repeats', default: 3, min: 1, max: 16 },
    { name: 'delay', default: 125, min: 1, max: 2000, unit: 'ms' },
    ...TUNING.map((name) => ({ name, default: 0, min: -100, max: 100, unit: 'cents' })),
    { name: 'mode', default: 0, min: 0, max: 1, values: ['random', 'params'] },
    { name: 'timing', default: 20, min: 0, max: 500, unit: 'ms' },
    { name: 'velocity', default: 16, min: -64, max: 64 },
    { name: 'detune', default: 10, min: -100, max: 100, unit: 'cents' },
  ],
};

export const Figures = () => (
  <figure class="dap-midi-monitor" data-midi-roll>
    <figcaption>Last 4 s: in <span class="dap-midi-key" data-in></span> grey, out <span class="dap-midi-key" data-out></span></figcaption>
    <canvas aria-label="The notes heard in grey under the notes sent, newest at the right"></canvas>
  </figure>
);

/** The monitor on the view's markup. */
export const monitor = (root: HTMLElement) => new MidiMonitor(root);
