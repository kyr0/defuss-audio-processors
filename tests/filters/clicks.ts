/** The plan's click tests (tests/click.ts) for a filter module: each parameter jumps from its default to 25% and to 75%
 * of its range at frame 24,000. A parameter that reaches the output smoothly scores below 3. One that keeps Vital's
 * per-call linear glide (Vital creates it unsmoothed, vendor/vital/src/synthesis/modules/filter_module.cpp:67-69) is
 * bounded by its score on 5c848f2, measured 2026-12-06, times 1.05, so a change that makes it worse fails. */
import { expect, test } from 'bun:test';
import type { Processor } from '../../src/processor.ts';
import { clickScore } from '../click.ts';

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
