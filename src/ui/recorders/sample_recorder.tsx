/** @jsxImportSource defuss */
/** The sample recorder's view file (plans/2026-12-09_17-05_recorders.md): its one parameter, the playback position
 * (0 to 1, which parameter cables move), the recorder's panel, and the recorder made on it.
 * VERIFIED: e2e/docs.ts. */
import { RecorderPanel } from './panel.tsx';
import { Recorder } from './recorder.ts';
import { SampleMedium } from './sample.ts';

export const spec = { name: 'sample_recorder', params: [{ name: 'position', default: 0, min: 0, max: 1 }] };

export const Figures = () => <RecorderPanel kind="sample" />;

export const recorder = (root: HTMLElement) => new Recorder(root.querySelector<HTMLElement>('.dap-recorder')!, new SampleMedium());
