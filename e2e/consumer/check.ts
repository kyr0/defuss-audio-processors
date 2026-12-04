// Type-level use of the published declarations (compiled with tsc --noEmit, never run).
// VERIFIED: make e2e compiles it with tsc --strict against the packed tarball.
import { graphInput, graphOutput, RingBuffer, type Live, type ParamEvent } from 'defuss-audio-processors';
import { plate } from 'defuss-audio-processors/effects/plate';
import { render as renderSvf, spec } from 'defuss-audio-processors/filters/trapezoidal_svf';
import { create, type FFT } from 'defuss-audio-processors/analysis/fft';
import { yin } from 'defuss-audio-processors/analysis/yin';

export async function chain(context: AudioContext, input: Float32Array[]): Promise<Float32Array[]> {
  const events: ParamEvent[] = [{ frame: 0, param: 'cutoff', value: 500 }];
  const filtered = await renderSvf({ sampleRate: context.sampleRate, input, events });
  const source = await graphInput(context, { channels: 1 });
  const reverb: Live = await plate.live(context, { input: source.rings, params: { decay: spec.params.length } });
  const sink = await graphOutput(context, { rings: reverb.output });
  sink.node.connect(context.destination);
  new RingBuffer(reverb.input[0]!, Float32Array).push(filtered[0]!, filtered[0]!.length);
  reverb.control.ramp('decay', 4, context.sampleRate);
  return filtered;
}

// yin's two output channels and the FFT's views, typed as a consumer reads them.
export async function pitch(sampleRate: number, input: Float32Array): Promise<{ hz: number; confidence: number; spectrum: FFT }> {
  const [hz, confidence] = await yin.render({ sampleRate, input: [input], params: { fmin: 80, hop: 0.01 }, capacity: 0.05 });
  const spectrum = await create(1024);
  spectrum.time.set(input.subarray(0, 1024));
  spectrum.forward();
  return { hz: hz![hz!.length - 1]!, confidence: confidence![confidence!.length - 1]!, spectrum };
}
