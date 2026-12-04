// Type-level use of the published declarations (compiled with tsc --noEmit, never run).
// VERIFIED: make e2e compiles it with tsc --strict against the packed tarball.
import { graphInput, graphOutput, RingBuffer, type Live, type ParamEvent } from 'defuss-audio-processors';
import { plate } from 'defuss-audio-processors/plate';
import { render as renderSvf, spec } from 'defuss-audio-processors/svf';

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
