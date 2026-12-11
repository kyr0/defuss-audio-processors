import { describe, expect, test } from 'bun:test';
import { jumpScores } from './click.ts';
import { processors } from './modules.ts';

// Requested 2026-12-06 (plans/2026-12-06_17-57_sound-controls-speed.md P1, then "check for more clicks":
// plans/2026-12-06_22-30_clicks-everywhere.md): no continuous parameter of a module that makes or shapes sound steps
// its output when it jumps or turns. Every such parameter jumps from its default to 0, 25, 75 and 100% of its range and
// from one end of the range to the other, at the test sine's peak, and turns the same way over 100 ms
// (tests/click.ts, jumpScores); both scores must stay below 3. Effects, filters and producers are scored as they
// sound; a modulator's output multiplies the test sine, as a gain it drives would. Left out: analysis modules and
// meters, outputs that are not audio or a gain (portamento_slope's pitch, legato_filter's note events,
// arp's and parameter_producer's value per step, which steps by design; trigger_random's value glides since
// 2026-12-07, so it is scored as a gain), and enumerated parameters (`values`), which switch modes. A new module or
// parameter joins the test without a list to edit.
//
// The exceptions, each bounded by its [jump, turn] scores measured on 2026-12-06 (x1.05, so a change that makes it
// worse fails), each by design and argued by measurement in its header. VERIFIED (2026-12-07, after the plan's six
// units): every other continuous parameter scores below 3; the units found and fixed more clicks at settings this test
// does not visit (their headers list them).
const BOUNDS: Record<string, [number, number]> = {
  'chorus.voices': [64.92, 663.60], // integer count: a change re-voices the module
  'random_lfo.noteOn': [1.00, 929.82], // a trigger: each note draws a new value
  'sine.note': [12.42, 1.00], // a pitch changes at once, phase-continuous (portamento_slope glides it)
  'vocoder.bands': [7.80, 140.84], // integer count: a change re-voices the module
  // the gate opens on the tone where the threshold passes its crest level: the attack's corner, as with a held
  // threshold (c/effects/gate.h)
  'gate.threshold': [1.11, 22.32],
  // the keyed gate's own key is the probe's tone: the same corner
  'sidechain_gate.threshold': [1.11, 22.32],
  // 0 is an instant attack: the turn reaches 0 at its last step and steps to 1, as the jump does (c/modulators/envelope.h)
  'envelope.attack': [1.02, 1123.64],
  // 0 ends the delay at once and starts the attack, the default 0.5 ms (with a 50 ms attack: 1.00 / 1.00)
  'envelope.delay': [1.00, 46.89],
  // sweeps that are loud either way: the turn is high and the jump low, and jump and turn peak alike where the sweep
  // crosses the 220 Hz test tone (a resonant cutoff, a phaser notch, a formant into the hard tanh; at resonance 0 the
  // same turns score below 3: c/lib/vital_filter.h, c/filters/formant_filter.h, c/effects/phaser.h)
  'svf_filter.cutoff': [1.26, 4.18], 'ladder_filter.cutoff': [1.19, 8.57], 'dirty_filter.cutoff': [1.22, 3.22],
  'phaser.center': [1.29, 6.67], 'phaser.modDepth': [1.27, 5.37], 'phaser.phaseOffset': [1.91, 6.63],
  'formant_filter.transpose': [1.01, 3.70], 'formant_filter.spread': [1.05, 5.06],
  // a slow depth turn passes through louder settings: held at depth 0.15 the right output's largest second difference
  // is 3.7 times the ends' (c/effects/chorus.h)
  'chorus.modDepth': [2.77, 4.82],
};

const SKIP = /^(portamento_slope|legato_filter|peak_meter|tempo|arp|parameter_producer)$/;
const group = (p: (typeof processors)[number]) => p.spec.wasm.pathname.split('/').at(-2)!;
const sounding = processors.filter((p) => group(p) !== 'analysis' && !SKIP.test(p.spec.name));

describe('parameter jumps and turns (tests/click.ts, jumpScores)', () => {
  for (const p of sounding)
    test(`${p.spec.name}: every continuous parameter jumps and turns below 3, or within its bound`, async () => {
      // the envelope sounds only between a note-on and a note-off
      const events = p.spec.name === 'envelope' ? [{ frame: 0, param: 'gate', value: 1 }] : [];
      for (const q of p.spec.params) {
        if (q.values) continue;
        const key = `${p.spec.name}.${q.name}`, [bj, bt] = BOUNDS[key] ?? [0, 0];
        const limits = [Math.max(3, bj * 1.05), Math.max(3, bt * 1.05)];
        let jump = 0, turn = 0;
        const at = (f: number) => q.min + f * (q.max - q.min);
        for (const [from, to] of [[q.default, at(0)], [q.default, at(0.25)], [q.default, at(0.75)], [q.default, at(1)], [at(0), at(1)], [at(1), at(0)]] as const) {
          if (from === to) continue;
          const s = await jumpScores(p, q.name, from, to, { asGain: group(p) === 'modulators', events });
          jump = Math.max(jump, s.jump);
          turn = Math.max(turn, s.turn);
        }
        const got = `${key}: jump ${jump.toFixed(2)} < ${limits[0]!.toFixed(2)} ${jump < limits[0]!}, turn ${turn.toFixed(2)} < ${limits[1]!.toFixed(2)} ${turn < limits[1]!}`;
        expect(got).toBe(got.replace(/false/g, 'true'));
        // a bound that a fix made unnecessary would hide the next regression up to its old score: drop it
        if (key in BOUNDS) expect(`${key} still needs its bound: ${jump >= 3 || turn >= 3}`).toBe(`${key} still needs its bound: true`);
      }
    }, 120_000);

  test('every bound names a parameter that exists', () => {
    const keys = new Set(sounding.flatMap((p) => p.spec.params.filter((q) => !q.values).map((q) => `${p.spec.name}.${q.name}`)));
    for (const key of Object.keys(BOUNDS)) expect(`${key}: ${keys.has(key)}`).toBe(`${key}: true`);
  });
});
