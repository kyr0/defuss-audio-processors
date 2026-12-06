/** The click tests of the filter modules (tests/click.ts).
 * - clickTests, the plan's first test (plans/2026-12-06_17-57_sound-controls-speed.md): each parameter jumps from its
 *   default to 25% and to 75% of its range at frame 24,000. A parameter that reaches the output smoothly scores below
 *   3. One that keeps Vital's per-call linear glide (Vital creates it unsmoothed,
 *   vendor/vital/src/synthesis/modules/filter_module.cpp:67-69) is bounded by its score on 5c848f2, measured
 *   2026-12-06, times 1.05, so a change that makes it worse fails.
 * - jumpTests, the click survey's (plans/2026-12-06_22-30_clicks-everywhere.md, jumpScores): each parameter jumps from
 *   its default to 0, 25, 75 and 100% of its range and from one end of the range to the other, at the test sine's peak,
 *   and turns the same way over 100 ms, at every setting given (each oversampling, say). Both scores must stay below 3,
 *   as tests/clicks.test.ts asks of every module at its defaults. A cutoff whose slow turn sweeps a resonance across
 *   the 220 Hz test tone is loud whether turned or jumped (c/lib/vital_filter.h has the measurement): for it the jump
 *   alone must stay below 3. */
import { expect, test } from 'bun:test';
import type { Processor } from '../../src/processor.ts';
import { clickScore, jumpScores } from '../click.ts';

const jumps = (p: Processor, name: string) => {
  const q = p.spec.params.find((x) => x.name === name)!;
  return [0.25, 0.75].map((f) => q.min + f * (q.max - q.min));
};

/** smooth: parameters that must score below 3; bounded: Vital's per-call glides and their 5c848f2 scores; settings:
 * parameter sets every score must hold at (e.g. each oversampling). */
export function clickTests(p: Processor, smooth: string[], bounded: Record<string, number> = {},
  settings: Record<string, number>[] = [{}]) {
  for (const name of smooth)
    test(`${name}: a jump to 25% or 75% of its range reaches the output smoothly (click score below 3)`, async () => {
      for (const params of settings)
        for (const target of jumps(p, name)) {
          const score = await clickScore(p, name, target, params);
          expect({ params, target, score: score < 3 ? 'below 3' : score }).toMatchObject({ score: 'below 3' });
        }
    });
  for (const [name, today] of Object.entries(bounded))
    test(`${name}: Vital's per-call glide scores at most ${(today * 1.05).toFixed(2)} (5c848f2: ${today})`, async () => {
      for (const params of settings)
        for (const target of jumps(p, name)) {
          const score = await clickScore(p, name, target, params);
          expect({ params, target, score: score <= today * 1.05 ? 'within' : score }).toMatchObject({ score: 'within' });
        }
    });
}

/** The six changes of tests/clicks.test.ts for a parameter. */
const changes = (p: Processor, name: string) => {
  const q = p.spec.params.find((x) => x.name === name)!, at = (f: number) => q.min + f * (q.max - q.min);
  return ([[q.default, at(0)], [q.default, at(0.25)], [q.default, at(0.75)], [q.default, at(1)], [at(0), at(1)], [at(1), at(0)]] as const)
    .filter(([from, to]) => from !== to);
};

/** smooth: parameters whose jumps and slow turns must score below 3; sweeps: parameters whose jumps must; settings:
 * parameter sets every score must hold at. */
export function jumpTests(p: Processor, smooth: string[], sweeps: string[] = [], settings: Record<string, number>[] = [{}]) {
  for (const [name, turnToo] of [...smooth.map((n) => [n, true] as const), ...sweeps.map((n) => [n, false] as const)])
    test(`${name}: a jump${turnToo ? ' and a slow turn' : ''} across its range score${turnToo ? '' : 's'} below 3 (jumpScores)`, async () => {
      for (const params of settings)
        for (const [from, to] of changes(p, name)) {
          const { jump, turn } = await jumpScores(p, name, from, to, { params });
          const got = { params, from, to, jump: jump < 3 ? 'below 3' : jump, turn: !turnToo || turn < 3 ? 'below 3' : turn };
          expect(got).toEqual({ ...got, jump: 'below 3', turn: 'below 3' });
        }
    }, 120_000);
}
