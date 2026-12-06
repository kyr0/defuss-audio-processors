/** The click score of plans/2026-12-06_17-57_sound-controls-speed.md: how much a parameter jump steps a processor's
 * output. A 220 Hz sine at 0.5 (in every input channel) runs through the processor; at frame 24,000 one parameter jumps
 * to `target`. The score is the largest second difference |y[n] - 2 y[n-1] + y[n-2]| of output channel 0 in the 64
 * samples after the jump over the largest one while steady (frames 20,000 to 24,000 and 36,000 to 40,000). Below 3 the
 * change reaches the output smoothly; a step in a gain or a cutoff scores in the tens to thousands. It cannot see a
 * step in a waveshaper whose steady output already has large second differences (a clipped sine's corners). Nor, as
 * the 2026-12-06 click survey found, a corner at the end of a glide over one 64-sample block (+64, past the window),
 * a step in a gain (the jump falls on a zero crossing of the sine) or zipper noise on a slow turn: `jumpScores` below
 * covers those, and tests/clicks.test.ts holds every module to it. */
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

/** The window, in frames after the jump, that `jumpScores` searches: long enough for a predelay, a block-wise glide's
 * end (the 64-sample corner that `clickScore`'s window misses) and a reverb tank's answer. */
export const JUMP_WINDOW = 12_000;
/** The frame of `jumpScores`' change: 24,055 puts it at the test sine's peak (220 Hz at 48 kHz: 110.25 cycles), where
 * a gain step is largest; CLICK_FRAME lies on a zero crossing, where a step in a gain shows only as a slope change
 * (about 35 times smaller in the score). */
export const JUMP_FRAME = 24_055;
/** Frames over which `jumpScores`' slow turn moves the parameter: 100 equal steps, one every 48 frames (100 ms). */
export const TURN_STEPS = 100, TURN_FRAMES = 48;

/** The click scores of the 2026-12-06 click survey (plans/2026-12-06_22-30_clicks-everywhere.md): a jump of `param`
 * from `from` to `to` at JUMP_FRAME, and the same change as a 100 ms slow turn, against two references, the
 * processor held at `from` and held at `to` for the whole render. Each score is the largest second difference
 * |y[n] - 2 y[n-1] + y[n-2]| of any output channel in the JUMP_WINDOW frames from the change on, over the largest the
 * references reach in the same frames (and 1e-7):
 * - `jump` over the larger of that and the slow turn's: a jump that sounds worse than turning the knob slowly;
 * - `turn`: a slow turn that clicks on its own (zipper noise, a coefficient that steps).
 * A change that legitimately passes through a louder state (a resonant cutoff sweeping across the test tone) scores
 * high on `turn` and low on `jump`. `asGain` multiplies each output by the test sine first: a modulator's output in
 * use. Below 3 the change is smooth. */
export async function jumpScores(processor: Processor, param: string, from: number, to: number, options: { asGain?: boolean; params?: Record<string, number>; events?: readonly { frame: number; param: string; value: number }[]; sampleRate?: number } = {}): Promise<{ jump: number; turn: number }> {
  const sampleRate = options.sampleRate ?? 48_000;
  const x = Float32Array.from({ length: 48_000 }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 220 * i) / sampleRate));
  const k = processor.spec.inputs;
  const render = async (start: number, events: { frame: number; param: string; value: number }[]) => {
    const out = await processor.render({ sampleRate, input: k === 0 ? undefined : Array.from({ length: k ?? 2 }, () => x), frames: k === 0 ? x.length : undefined, params: { ...options.params, [param]: start }, events: [...(options.events ?? []), ...events] });
    return options.asGain ? out.map((y) => y.map((v, i) => v * (x[i] ?? 0))) : out;
  };
  const [jump, turn, held, after] = await Promise.all([
    render(from, [{ frame: JUMP_FRAME, param, value: to }]),
    render(from, Array.from({ length: TURN_STEPS }, (_, i) => ({ frame: JUMP_FRAME + TURN_FRAMES * i, param, value: from + ((i + 1) / TURN_STEPS) * (to - from) }))),
    render(from, []),
    render(to, []),
  ]);
  const peak = (y: Float32Array) => {
    let m = 0;
    for (let i = JUMP_FRAME - 1; i < JUMP_FRAME + JUMP_WINDOW; i++) m = Math.max(m, Math.abs(y[i]! - 2 * y[i - 1]! + y[i - 2]!));
    return m;
  };
  let jumpScore = 0, turnScore = 0;
  for (let c = 0; c < jump.length; c++) {
    const floor = Math.max(1e-7, peak(held[c]!), peak(after[c]!)), t = peak(turn[c]!);
    jumpScore = Math.max(jumpScore, peak(jump[c]!) / Math.max(floor, t));
    turnScore = Math.max(turnScore, t / floor);
  }
  return { jump: jumpScore, turn: turnScore };
}
