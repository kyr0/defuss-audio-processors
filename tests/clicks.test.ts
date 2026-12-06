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
// trigger_random's value per note), and enumerated parameters (`values`), which switch modes. A new module or
// parameter joins the test without a list to edit.
//
// The exceptions, each bounded by its [jump, turn] scores measured on 2026-12-06 (x1.05, so a change that makes it
// worse fails): first the ones by design; then the open ones the click survey found, which the plan's units fix and
// remove from this list.
const BOUNDS: Record<string, [number, number]> = {
  'chorus.voices': [64.92, 663.60], // integer count: a change re-voices the module
  'random_lfo.noteOn': [1.00, 929.82], // a trigger: each note draws a new value
  'sine.note': [12.42, 1.00], // a pitch changes at once, phase-continuous (portamento_slope glides it)
  'vocoder.bands': [7.80, 140.84], // integer count: a change re-voices the module
  // the gate opens on the tone where the threshold passes its crest level: the attack's corner, as with a held
  // threshold (c/effects/gate.h)
  'gate.threshold': [1.11, 22.32],
  // open (plans/2026-12-06_22-30_clicks-everywhere.md)
  'chorus.wet': [29.23, 1.16], 'chorus.feedback': [9.03, 1.03], 'chorus.filterSpread': [7.90, 1.00],
  'chorus.modDepth': [13.18, 4.79], 'chorus.delay1': [7.83, 1.79], 'chorus.delay2': [4.65, 1.38],
  'comb_filter.cutoff': [3.98, 5.00], 'comb_filter.resonance': [6.45, 1.47], 'comb_filter.blend': [14.78, 1.47],
  'comb_filter.transpose': [22.45, 1.01],
  'diode_filter.drive': [14.29, 1.34],
  'dirty_filter.cutoff': [1.22, 3.22], 'dirty_filter.resonance': [5.74, 1.02], 'dirty_filter.blend': [4.94, 1.18],
  'envelope.delay': [1.00, 46.89], 'envelope.attack': [1.02, 1123.64], 'envelope.sustain': [12.91, 1.09],
  'flanger.wet': [12.29, 1.00], 'flanger.feedback': [3.37, 1.00], 'flanger.center': [67.42, 10.76],
  'formant_filter.x': [4.16, 1.01], 'formant_filter.y': [4.38, 1.00], 'formant_filter.transpose': [18.03, 2.95],
  'formant_filter.resonance': [3.64, 1.00], 'formant_filter.spread': [3.72, 4.79],
  'ladder_filter.cutoff': [1.19, 8.57], 'ladder_filter.drive': [8.40, 1.23], 'ladder_filter.blend': [10.32, 1.25],
  'linkwitz_riley_filter.cutoff': [7.45, 1.48],
  'phaser.center': [1.29, 6.67], 'phaser.modDepth': [6.20, 5.37], 'phaser.phaseOffset': [1.60, 6.64],
  'phaser.blend': [3.62, 1.02],
  'phaser_filter.resonance': [4.59, 1.36], 'phaser_filter.blend': [9.38, 1.01],
  'sallen_key_filter.drive': [14.22, 1.44], 'sallen_key_filter.blend': [14.03, 1.67],
  'sine.level': [15.38, 19.75], 'sine.phase': [77.50, 13.85],
  'svf_filter.cutoff': [1.26, 4.18], 'svf_filter.drive': [6.54, 1.00], 'svf_filter.blend': [9.38, 1.94],
  'svf_filter.gain': [7.98, 1.21],
  'synth_lfo.smoothTime': [1.44, 769.03],
  'triangle.phase': [11.36, 1.37],
};

const SKIP = /^(portamento_slope|legato_filter|trigger_random|peak_meter|tempo)$/;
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
      }
    }, 120_000);

  test('every bound names a parameter that exists', () => {
    const keys = new Set(sounding.flatMap((p) => p.spec.params.filter((q) => !q.values).map((q) => `${p.spec.name}.${q.name}`)));
    for (const key of Object.keys(BOUNDS)) expect(`${key}: ${keys.has(key)}`).toBe(`${key}: true`);
  });
});
