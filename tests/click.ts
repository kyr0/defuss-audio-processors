/** The click score of plans/2026-12-06_17-57_sound-controls-speed.md: how much a parameter jump steps a processor's
 * output. A 220 Hz sine at 0.5 (in every input channel) runs through the processor; at frame 24,000 one parameter jumps
 * to `target`. The score is the largest second difference |y[n] - 2 y[n-1] + y[n-2]| of output channel 0 in the 64
 * samples after the jump over the largest one while steady (frames 20,000 to 24,000 and 36,000 to 40,000). Below 3 the
 * change reaches the output smoothly; a step in a gain or a cutoff scores in the tens to thousands. It cannot see a
 * step in a waveshaper whose steady output already has large second differences (a clipped sine's corners). */
import type { Processor } from '../src/processor.ts';

export const CLICK_FRAME = 24_000;

export async function clickScore(processor: Processor, param: string, target: number, params: Record<string, number> = {}, sampleRate = 48_000): Promise<number> {
  const x = Float32Array.from({ length: 48_000 }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 220 * i) / sampleRate));
  const k = processor.spec.inputs;
  const input = k === 0 ? [] : Array.from({ length: k ?? 2 }, () => x);
  const [y] = await processor.render({ sampleRate, input, params, events: [{ frame: CLICK_FRAME, param, value: target }] });
  const d2 = (i: number) => Math.abs(y![i]! - 2 * y![i - 1]! + y![i - 2]!);
  let at = 0, steady = 1e-7;
  for (let i = CLICK_FRAME - 1; i < CLICK_FRAME + 64; i++) at = Math.max(at, d2(i));
  for (let i = CLICK_FRAME - 4_000; i < CLICK_FRAME - 2; i++) steady = Math.max(steady, d2(i));
  for (let i = CLICK_FRAME + 12_000; i < CLICK_FRAME + 16_000; i++) steady = Math.max(steady, d2(i));
  return at / steady;
}
