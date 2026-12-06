import { describe, expect, test } from 'bun:test';
import { plate } from '../../src/effects/plate.ts';
import { clickScore, jumpScores } from '../click.ts';
import { impulse, noise, same, SR } from '../dsp.ts';

const DRY = { damping: 20000, bandwidth: 20000, modDepth: 0, predelay: 0 };

/** RT60 from the -5 to -35 dB span of the Schroeder backward integral of the stereo energy. */
function rt60(l: Float32Array, r: Float32Array, sampleRate = SR): number {
  const tail = new Float64Array(l.length);
  let acc = 0;
  for (let i = l.length - 1; i >= 0; i--) tail[i] = acc += l[i]! ** 2 + r[i]! ** 2;
  const at = (dB: number) => tail.findIndex((e) => 10 * Math.log10(e / tail[0]!) <= dB);
  return ((at(-35) - at(-5)) / sampleRate) * 2;
}

describe('plate', () => {
  for (const decay of [0.1, 0.5, 1, 3, 10])
    test(`decay ${decay} s measures as RT60 ${decay} s within max(0.08 s, 4%)`, async () => {
      const [l, r] = await plate.render({ sampleRate: SR, input: [impulse(SR / 10)], tail: decay * 3, params: { ...DRY, decay } });
      // Observed 0.175, 0.56, 1.074, 3.10 and 9.73 s: modes near the allpasses' group-delay peaks ring longer.
      expect(Math.abs(rt60(l!, r!) - decay)).toBeLessThan(Math.max(0.08, 0.04 * decay));
    });

  test('predelay shifts the whole response by exactly its length', async () => {
    const base = await plate.render({ sampleRate: SR, input: [impulse(SR / 2)], params: DRY });
    const late = await plate.render({ sampleRate: SR, input: [impulse(SR / 2)], params: { ...DRY, predelay: 0.1 } });
    for (const c of [0, 1]) {
      expect(late[c]!.subarray(0, 4800).every((v) => v === 0)).toBe(true);
      expect(same(late[c]!.subarray(4800), base[c]!.subarray(0, SR / 2 - 4800))).toBe(true);
    }
  });

  test('the tail ends in exact zeros, never in subnormal numbers', async () => {
    const [l, r] = await plate.render({ sampleRate: SR, input: [impulse(SR / 10)], tail: 4, params: { decay: 0.2 } });
    for (const y of [l!, r!]) {
      expect(y.some((v) => v !== 0 && Math.abs(v) < 2 ** -126)).toBe(false);
      expect(y.subarray(y.length - SR).every((v) => v === 0)).toBe(true);
    }
  });

  for (const sampleRate of [22050, 44100, 96000, 192000])
    test(`at ${sampleRate} Hz the decay time holds (1 s within 0.1 s)`, async () => {
      const [l, r] = await plate.render({ sampleRate, input: [impulse(sampleRate / 10)], tail: 3, params: { ...DRY, decay: 1 } });
      // Observed 1.086, 1.085, 1.024 and 1.002 s.
      expect(Math.abs(rt60(l!, r!, sampleRate) - 1)).toBeLessThan(0.1);
    });

  test('takes exactly one input channel', async () => {
    await expect(plate.render({ sampleRate: SR, input: [impulse(8), impulse(8)] })).rejects.toThrow(/1 input/);
  });
});

describe('plate: mix', () => {
  // 4803 frames: the last block ends in samples the scalar tick computes after the groups of four.
  const x = noise(4803, 9, 0.5);

  test('mix 0 passes the input to both channels bit for bit', async () => {
    const [l, r] = await plate.render({ sampleRate: SR, input: [x], params: { mix: 0, decay: 5 } });
    expect(same(l!, x)).toBe(true);
    expect(same(r!, x)).toBe(true);
  });

  test('mix 0.5 and 0.2 are the blends of the input and each wet channel', async () => {
    const wet = await plate.render({ sampleRate: SR, input: [x] });
    for (const mix of [0.5, 0.2]) {
      const y = await plate.render({ sampleRate: SR, input: [x], params: { mix } });
      for (const c of [0, 1]) {
        const expected = Float32Array.from(x, (v, i) => mix * wet[c]![i]! + (1 - mix) * v);
        // Observed at most 3.0e-8: float rounding.
        expect(y[c]!.reduce((m, v, i) => Math.max(m, Math.abs(v - expected[i]!)), 0)).toBeLessThan(1e-6);
        // The groups of four (SIMD) and the scalar tail both compute mix * wet + (1 - mix) * x in float, bit for bit.
        const f = Math.fround, m = f(mix), d = f(1 - m);
        expect(same(y[c]!, Float32Array.from(x, (v, i) => f(f(m * wet[c]![i]!) + f(d * v))))).toBe(true);
      }
    }
  });

  test('the input is not delayed; the wet starts at the shortest output tap (266 and 353 samples at 29761 Hz)', async () => {
    const [l, r] = await plate.render({ sampleRate: SR, input: [impulse(SR / 10)], params: { predelay: 0, mix: 0.5 } });
    const first = (y: Float32Array) => y.findIndex((v, i) => i > 0 && v !== 0);
    expect([l![0], r![0]]).toEqual([0.5, 0.5]);
    expect([first(l!), first(r!)]).toEqual([Math.round((266 * SR) / 29761), Math.round((353 * SR) / 29761)]);
  });

  test('at mix 0 the tank keeps running: raising the mix brings in the tail already under way, gliding', async () => {
    // The mix glides from its event's sample on through c/lib/smooth.h's two stages, each a one-pole with a =
    // exp(-1 / (0.005 s 48 kHz)): m[n] = 1 - a^k (1 + k (1 - a)), k = n - 2000, in float32 until both stages lie within
    // 1e-6 of 1 or stall there, and then 1. The output is the blend of the wet render at mix 1 and the input, within
    // 3e-5 of the double-precision model (measured 5.9e-6 on 2026-12-06: the float32 glide's rounding), and from where
    // the model lies within 1e-6 of 1 on, the wet render bit for bit (the float glide ended at 5409, the model's point is
    // 6005).
    const events = [{ frame: 0, param: 'mix', value: 0 }, { frame: 2001, param: 'mix', value: 1 }];
    const long = noise(SR / 2, 1, 0.5);
    const wet = await plate.render({ sampleRate: SR, input: [long] });
    const y = await plate.render({ sampleRate: SR, input: [long], events });
    const a = Math.exp(-1 / (0.005 * SR)), rest = (k: number) => a ** k * (1 + k * (1 - a));
    let settled = 2001;
    while (rest(settled - 2000) > 1e-6) settled++;
    for (const c of [0, 1]) {
      expect(same(y[c]!.subarray(0, 2001), long.subarray(0, 2001))).toBe(true);
      let worst = 0;
      for (let n = 2001; n < settled; n++) {
        const m = 1 - rest(n - 2000);
        worst = Math.max(worst, Math.abs(y[c]![n]! - (m * wet[c]![n]! + (1 - m) * long[n]!)));
      }
      expect(worst).toBeLessThan(3e-5);
      expect(same(y[c]!.subarray(settled), wet[c]!.subarray(settled))).toBe(true);
    }
  });

  test('a mix change reaches the output smoothly: click scores below 3', async () => {
    // tests/click.ts, from mix 1 to 0.25, 0.75 and 0. Without the glide, 293.2 and 97.6 (0.25 and 0.75).
    for (const target of [0.25, 0.75, 0]) expect({ target, ok: (await clickScore(plate, 'mix', target)) < 3 }).toEqual({ target, ok: true });
  });
});

describe('plate: glides', () => {
  // Requested 2026-12-06 (plans/2026-12-06_22-30_clicks-everywhere.md): no parameter jump or slow turn clicks. Each case
  // below clicked through 3d87fea's build, which stepped every coefficient and the predelay read (tests/click.ts'
  // jumpScores, worst [jump, turn] of the six cases measured on 2026-12-06): decay with open filters [19.26, 484.23],
  // damping at a 10 s decay [30.22, 3.15], predelay at mix 0.5 [1.74, 87.28]. tests/clicks.test.ts holds every
  // parameter to the same bound at the defaults.
  const cases = [['decay', { damping: 20000, bandwidth: 20000 }], ['damping', { decay: 10 }], ['predelay', { mix: 0.5 }]] as const;
  for (const [name, params] of cases)
    test(`${name} jumps and turns below 3 at ${JSON.stringify(params)}`, async () => {
      const q = plate.spec.params.find((p) => p.name === name)!, at = (f: number) => q.min + f * (q.max - q.min);
      for (const [from, to] of [[q.default, at(0)], [q.default, at(0.25)], [q.default, at(0.75)], [q.default, at(1)], [at(0), at(1)], [at(1), at(0)]]) {
        const { jump, turn } = await jumpScores(plate, name, from!, to!, { params });
        expect({ from, to, smooth: jump < 3 && turn < 3 }).toEqual({ from, to, smooth: true });
      }
    });

  test('a predelay change crossfades the two reads at the tank input over 10 ms', async () => {
    // From the predelay read on, the plate is linear and, at modDepth 0, time-invariant, so a crossfade from d0 to d1 at
    // frame F renders as the sum of the plate at d0 fed (1 - g) x and the plate at d1 fed g x, where g is the new read's
    // share at the tank input: 0 before F, then the smoothstep 3 t^2 - 2 t^3 at t = (n - F + 1) / 480 (in float, as the
    // module computes it), 1 from F + 480 on. Measured within 2.5e-7 (float rounding of the tank's sums).
    const n = 20000, F = 6000, d0 = 0.01, d1 = 0.03, f = Math.fround;
    const g = (m: number) => {
      if (m < F) return 0;
      const t = f(Math.min(m - F + 1, 480) / 480);
      return f(f(t * t) * f(3 - f(2 * t)));
    };
    const x = noise(n, 3, 0.5), params = { modDepth: 0, decay: 3 };
    const [D0, D1] = [d0 * SR, d1 * SR];
    const a = await plate.render({ sampleRate: SR, input: [x.map((v, m) => (1 - g(m + D0)) * v)], params: { ...params, predelay: d0 } });
    const b = await plate.render({ sampleRate: SR, input: [x.map((v, m) => g(m + D1) * v)], params: { ...params, predelay: d1 } });
    const y = await plate.render({ sampleRate: SR, input: [x], params: { ...params, predelay: d0 }, events: [{ frame: F, param: 'predelay', value: d1 }] });
    for (const c of [0, 1]) expect(y[c]!.reduce((m, v, i) => Math.max(m, Math.abs(v - a[c]![i]! - b[c]![i]!)), 0)).toBeLessThan(1e-5);
  });

  test('a predelay change during a crossfade waits for its end', async () => {
    // The crossfade from frame 6000 runs through frame 6479: a change at 6100 starts its own at 6480, as a change at 6480
    // does, and one at 6481 starts a sample later.
    const x = noise(16000, 5, 0.5);
    const render = async (frame: number) => (await plate.render({ sampleRate: SR, input: [x], events: [
      { frame: 6000, param: 'predelay', value: 0.03 }, { frame, param: 'predelay', value: 0.05 }] }))[0]!;
    const waited = await render(6100);
    expect(same(waited, await render(6480))).toBe(true);
    expect(same(waited, await render(6481))).toBe(false);
  });

  test('a reset ends every glide and the crossfade at their targets', async () => {
    // Changes at frame 1000 glide; a reset at 1100 gives from there what a fresh render of the rest gives with the new
    // values set from its start.
    const x = noise(12000, 7, 0.5), to = { predelay: 0.05, decay: 5, damping: 2000, bandwidth: 3000, modDepth: 1.5, mix: 0.5 };
    const events = [...Object.entries(to).map(([param, value]) => ({ frame: 1000, param, value })), { frame: 1100, reset: true as const }];
    const y = await plate.render({ sampleRate: SR, input: [x], events });
    const fresh = await plate.render({ sampleRate: SR, input: [x.subarray(1100)], params: to });
    for (const c of [0, 1]) expect(same(y[c]!.subarray(1100), fresh[c]!)).toBe(true);
  });
});
