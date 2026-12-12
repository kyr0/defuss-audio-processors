/** Every module's and tool's view file by its export path (plans/2026-12-08_21-49_hero-rig-workflow.md P3), loaded
 * on demand: a page shows one card at a time and the rig a few modules, so it loads only those views and, with them,
 * only those modules.
 * Why loaders rather than one static map: a static map would import all 74 modules with the page.
 * VERIFIED: tests/ui/views.test.ts loads every entry and finds its module or tool; e2e/docs.ts renders each card. */
import type { Processor } from '../processor.ts';
import type { ControlSpec } from '../spec.ts';
import type { Recorder } from './recorders/recorder.ts';
import type { MidiMonitor } from './midi-monitor.ts';
import type { ViewContext } from './bind.ts';
import type { SetParam } from './pads.tsx';
import type { ToolHost, ToolRun } from './analysis/live.ts';

/** What a view file exports: its module (or its tool's entry), the figures beside the module's controls, the binder
 * that gives them behaviour, and a tool's own controls. */
export interface ViewFile {
  processor?: Processor;
  tool?: unknown;
  Figures?: (props: { id: string }) => JSX.Element | JSX.Element[];
  bind?: (root: HTMLElement, set: SetParam, view: ViewContext) => (params: Record<string, number>) => void;
  Controls?: (props: { id: string }) => JSX.Element | JSX.Element[];
  /** A meter's newest frame of outputs on its figures. */
  reading?: (root: HTMLElement, values: readonly number[]) => void;
  /** A tool's streaming analysis of a live input, with its screen and result panel. */
  live?: (host: ToolHost) => Promise<ToolRun>;
  /** A module that runs on the main thread (a recorder, the MIDI transformer): its controls' spec. */
  spec?: ControlSpec;
  /** A recorder made on the view's markup. */
  recorder?: (root: HTMLElement) => Recorder;
  /** The MIDI transformer's monitor made on the view's markup. */
  monitor?: (root: HTMLElement) => MidiMonitor;
}

export const VIEWS: Readonly<Record<string, () => Promise<ViewFile>>> = {
  'effects/adaa_saturate': () => import('./effects/adaa_saturate.tsx'),
  'effects/chorus': () => import('./effects/chorus.tsx'),
  'effects/clipper': () => import('./effects/clipper.tsx'),
  'effects/delay': () => import('./effects/delay.tsx'),
  'effects/delay_line': () => import('./effects/delay_line.tsx'),
  'effects/distortion': () => import('./effects/distortion.tsx'),
  'effects/dynamic_eq': () => import('./effects/dynamic_eq.tsx'),
  'effects/equalizer': () => import('./effects/equalizer.tsx'),
  'effects/exciter': () => import('./effects/exciter.tsx'),
  'effects/flanger': () => import('./effects/flanger.tsx'),
  'effects/frequency_shifter': () => import('./effects/frequency_shifter.tsx'),
  'effects/gate': () => import('./effects/gate.tsx'),
  'effects/limiter': () => import('./effects/limiter.tsx'),
  'effects/multiband_compressor': () => import('./effects/multiband_compressor.tsx'),
  'effects/parametric_eq': () => import('./effects/parametric_eq.tsx'),
  'effects/phaser': () => import('./effects/phaser.tsx'),
  'effects/pitch_shifter': () => import('./effects/pitch_shifter.tsx'),
  'effects/reverb': () => import('./effects/reverb.tsx'),
  'effects/defuss_reverb': () => import('./effects/defuss_reverb.tsx'),
  'effects/sidechain_compressor': () => import('./effects/sidechain_compressor.tsx'),
  'effects/sidechain_gate': () => import('./effects/sidechain_gate.tsx'),
  'effects/sidechain_eq': () => import('./effects/sidechain_eq.tsx'),
  'effects/stereo_imager': () => import('./effects/stereo_imager.tsx'),
  'effects/stutter': () => import('./effects/stutter.tsx'),
  'effects/tape_stop': () => import('./effects/tape_stop.tsx'),
  'effects/transient_shaper': () => import('./effects/transient_shaper.tsx'),
  'effects/vocoder': () => import('./effects/vocoder.tsx'),
  'effects/volume_shaper': () => import('./effects/volume_shaper.tsx'),
  'filters/comb_filter': () => import('./filters/comb_filter.tsx'),
  'filters/dc_filter': () => import('./filters/dc_filter.tsx'),
  'filters/decimator': () => import('./filters/decimator.tsx'),
  'filters/diode_filter': () => import('./filters/diode_filter.tsx'),
  'filters/dirty_filter': () => import('./filters/dirty_filter.tsx'),
  'filters/fir_halfband_decimator': () => import('./filters/fir_halfband_decimator.tsx'),
  'filters/formant_filter': () => import('./filters/formant_filter.tsx'),
  'filters/iir_halfband_decimator': () => import('./filters/iir_halfband_decimator.tsx'),
  'filters/ladder_filter': () => import('./filters/ladder_filter.tsx'),
  'filters/linkwitz_riley_filter': () => import('./filters/linkwitz_riley_filter.tsx'),
  'filters/onepole_filter': () => import('./filters/onepole_filter.tsx'),
  'filters/phaser_filter': () => import('./filters/phaser_filter.tsx'),
  'filters/sallen_key_filter': () => import('./filters/sallen_key_filter.tsx'),
  'filters/svf_filter': () => import('./filters/svf_filter.tsx'),
  'filters/trapezoidal_svf': () => import('./filters/trapezoidal_svf.tsx'),
  'filters/upsampler': () => import('./filters/upsampler.tsx'),
  'modulators/envelope': () => import('./modulators/envelope.tsx'),
  'modulators/envelope_follower': () => import('./modulators/envelope_follower.tsx'),
  'modulators/interpolator': () => import('./modulators/interpolator.tsx'),
  'modulators/random_lfo': () => import('./modulators/random_lfo.tsx'),
  'modulators/step_gate': () => import('./modulators/step_gate.tsx'),
  'modulators/synth_lfo': () => import('./modulators/synth_lfo.tsx'),
  'modulators/trigger_random': () => import('./modulators/trigger_random.tsx'),
  'modulators/midi_transformer': () => import('./modulators/midi_transformer.tsx'),
  'producers/arp': () => import('./producers/arp.tsx'),
  'recorders/midi_recorder': () => import('./recorders/midi_recorder.tsx'),
  'recorders/sample_recorder': () => import('./recorders/sample_recorder.tsx'),
  'producers/dm808': () => import('./producers/dm808.tsx'),
  'producers/dm909': () => import('./producers/dm909.tsx'),
  'producers/jl8000': () => import('./producers/jl8000.tsx'),
  'producers/la303': () => import('./producers/la303.tsx'),
  'producers/lm1': () => import('./producers/lm1.tsx'),
  'producers/ls101': () => import('./producers/ls101.tsx'),
  'producers/noise': () => import('./producers/noise.tsx'),
  'producers/parameter_producer': () => import('./producers/parameter_producer.tsx'),
  'producers/sample_source': () => import('./producers/sample_source.tsx'),
  'producers/saw': () => import('./producers/saw.tsx'),
  'producers/sine': () => import('./producers/sine.tsx'),
  'producers/square': () => import('./producers/square.tsx'),
  'producers/triangle': () => import('./producers/triangle.tsx'),
  'producers/vaccine_b': () => import('./producers/vaccine_b.tsx'),
  'utilities/legato_filter': () => import('./utilities/legato_filter.tsx'),
  'utilities/loudness_match': () => import('./utilities/loudness_match.tsx'),
  'utilities/mixer': () => import('./utilities/mixer.tsx'),
  'utilities/peak_meter': () => import('./utilities/peak_meter.tsx'),
  'utilities/portamento_slope': () => import('./utilities/portamento_slope.tsx'),
  'utilities/resampler': () => import('./utilities/resampler.tsx'),
  'analysis/basic_pitch': () => import('./analysis/basic_pitch.tsx'),
  'analysis/chords': () => import('./analysis/chords.tsx'),
  'analysis/correlation_meter': () => import('./analysis/correlation_meter.tsx'),
  'analysis/fft': () => import('./analysis/fft.tsx'),
  'analysis/key_detect': () => import('./analysis/key_detect.tsx'),
  'analysis/loudness_meter': () => import('./analysis/loudness_meter.tsx'),
  'analysis/sung_notes': () => import('./analysis/sung_notes.tsx'),
  'analysis/tapping': () => import('./analysis/tapping.tsx'),
  'analysis/tempo_detect': () => import('./analysis/tempo_detect.tsx'),
  'analysis/yin': () => import('./analysis/yin.tsx'),
};
