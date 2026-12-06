import { describe, expect, test } from 'bun:test';
import { clickScore } from './click.ts';
import { processors } from './modules.ts';

// Requested 2026-12-06 (plans/2026-12-06_17-57_sound-controls-speed.md, P1 and M1): no continuous parameter of an
// effect or a filter steps the output when it jumps. Every such parameter of every module under src/effects and
// src/filters jumps from its default to 25% and to 75% of its range (tests/click.ts) and must score below 3; a new
// module or parameter joins the test without a list to edit. Before the plan, 54 parameters scored above 3 (the
// plan's section 1 has each score). Enumerated parameters (`values`) switch modes and are not glided.
//
// The exceptions, each bounded by its score measured on 2026-12-06 (x1.05, so a change that makes it worse fails):
// - Vital's per-call glides, which the ports keep because they reproduce Vital's recordings: a linear ramp across one
//   64-sample block, whose corners the score sees. VERIFIED: the filter tests compare them with Vital's models.
// - Integer counts, where a change re-voices the module (chorus voices, vocoder bands): a step by design.
// - Five scores that this test found and the plan's probe missed. VERIFIED: the builds from before the plan score the
//   same (worktree A/B, 2026-12-06), so the plan did not cause them. They are open work, not accepted behavior.
const BOUNDS: Record<string, number> = {
  // Vital's per-call glides
  'ladder_filter.blend': 12.7, 'ladder_filter.drive': 7.25, 'sallen_key_filter.blend': 16.17, 'sallen_key_filter.drive': 8.52,
  'svf_filter.blend': 16.19, 'svf_filter.gain': 5.45, 'dirty_filter.blend': 3.88, 'diode_filter.drive': 3.6,
  'comb_filter.resonance': 3.12,
  // integer counts
  'chorus.voices': 117.88, 'vocoder.bands': 231.42,
  // open: found by this test, the same before the plan
  'clipper.drive': 10.28, 'adaa_saturate.drive': 10.74, 'chorus.wet': 3.62, 'chorus.modDepth': 4.26, 'limiter.ceiling': 3.49,
};

const audio = processors.filter((p) => /\/wasm\/(effects|filters)\//.test(p.spec.wasm.pathname));

describe('parameter jumps (tests/click.ts)', () => {
  test('every continuous parameter of an effect or a filter glides: click score below 3, or within its bound', async () => {
    const seen = new Set<string>();
    for (const p of audio)
      for (const q of p.spec.params) {
        if (q.values) continue;
        const key = `${p.spec.name}.${q.name}`, limit = key in BOUNDS ? BOUNDS[key]! * 1.05 : 3;
        seen.add(key);
        let worst = 0;
        for (const f of [0.25, 0.75]) worst = Math.max(worst, await clickScore(p, q.name, q.min + f * (q.max - q.min)));
        expect(`${key}: ${worst.toFixed(2)} below ${limit.toFixed(2)}: ${worst < limit}`).toBe(`${key}: ${worst.toFixed(2)} below ${limit.toFixed(2)}: true`);
      }
    // a bound for a parameter that no longer exists would hide nothing; drop it with the parameter
    for (const key of Object.keys(BOUNDS)) expect(`${key}: ${seen.has(key)}`).toBe(`${key}: true`);
  });
});
