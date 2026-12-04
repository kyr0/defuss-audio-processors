/** Renders a generator through the engine with raw control records, so a test can place RESET records (which
 * render() has no event for) next to parameter events. */
import { createEngine } from '../../src/offline.ts';
import type { Processor } from '../../src/processor.ts';
import { RESET } from '../../src/spec.ts';
import { SR } from '../dsp.ts';

export type ControlRecord = readonly [frame: number, param: string, value: number];

export async function renderRecords(
  p: Processor, frames: number, params: Record<string, number>, records: ControlRecord[],
): Promise<Float32Array[]> {
  const engine = createEngine(p.spec, await p.load(), SR, p.spec.outputs!, params);
  const code = (name: string) => (name === 'reset' ? RESET : p.spec.params.findIndex((q) => q.name === name));
  for (const [frame, name, value] of records) engine.schedule(frame, code(name), value);
  const out: Float32Array[] = engine.outputs.map(() => new Float32Array(frames));
  for (let at = 0; at < frames; at += engine.block) {
    const n = Math.min(engine.block, frames - at);
    engine.process(n);
    engine.outputs.forEach((b, c) => out[c]!.set(b.subarray(0, n), at));
  }
  return out;
}
