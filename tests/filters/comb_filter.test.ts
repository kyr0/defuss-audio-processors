import { describe, expect, test } from 'bun:test';
import { combFilter } from '../../src/filters/comb_filter.ts';
import { createEngine } from '../../src/offline.ts';
import { RESET } from '../../src/spec.ts';
import { noise, response, same, sine, SR } from '../dsp.ts';
import { expectFixture, fixture, type Fixture } from '../vital.ts';

/** Renders a fixture case; its "reset" events become reset records on the engine. */
async function renderCase(f: Fixture): Promise<Float32Array[]> {
  const events = f.json.events.filter((e) => e.param !== 'reset');
  const resets = f.json.events.filter((e) => e.param === 'reset');
  if (!resets.length) return combFilter.render({ sampleRate: SR, input: f.input!, params: f.json.params, events });
  return renderWithResets(f.input!, f.json.params, resets.map((e) => e.frame));
}

async function renderWithResets(input: Float32Array[], params: Record<string, number>, resets: number[]) {
  const engine = createEngine(combFilter.spec, await combFilter.load(), SR, input.length, params);
  for (const frame of resets) engine.schedule(frame, RESET, 0);
  const n = input[0]!.length;
  const out = input.map(() => new Float32Array(n));
  for (let b = 0; b < n; b += engine.block) {
    const m = Math.min(engine.block, n - b);
    engine.inputs.forEach((buffer, c) => buffer.set(input[c]!.subarray(b, b + m)));
    engine.process(m);
    engine.outputs.forEach((buffer, c) => out[c]!.set(buffer.subarray(0, m), b));
  }
  return out;
}

describe('comb_filter (Vital port)', () => {
  // Vital's arithmetic in Vital's order. Where a case differs, the cause is libm: musl's tanf rounds the band-spread
  // feedback filter's coefficient 1 ULP away from Apple's (at 800 Hz and 2 kHz in these cases; a probe compared every
  // libm-derived setup value), and the measured error stays at the rounding level of the output.
  const tolerance: Record<string, number> = {
    band_spread_comb: 5e-7, // measured 2.8e-7
    band_spread_positive_flange: 5e-7, // measured 2.4e-7
  };
  for (const name of ['comb_noise', 'comb_negative', 'positive_flange', 'negative_flange', 'band_spread_comb',
    'band_spread_positive_flange', 'band_spread_negative_flange', 'changes', 'reset'])
    test(`${name}: equals Vital's output${tolerance[name] ? ` within ${tolerance[name]}` : ''}`, async () => {
      const f = fixture('filters/comb_filter', name);
      await expectFixture(await renderCase(f), f, tolerance[name] ?? 0);
    });

  test('the response is scale HP / (1 - feedback HP z^-(P + 1)), P = rate / cutoff: the peak sits below the cutoff', async () => {
    // Low/high comb with blend 1: the lowpass and its complement add back to their input, so the loop holds only the
    // one-pole highpass four octaves below the cutoff (Vital's coefficient tan(w / (w + 1))). A quiet tone keeps the
    // loop's hardTanh linear.
    const cutoff = 1000, resonance = 0.9;
    const feedback = (2 * resonance - 1) / Math.sqrt(Math.abs(2 * resonance - 1) + 0.00001);
    const scale = 1 - (feedback * feedback) / 2;
    const w2 = (Math.PI * cutoff) / 16 / SR;
    const c = Math.tan(w2 / (w2 + 1));
    const expected = (hz: number) => {
      const w = (2 * Math.PI * hz) / SR;
      type C = [number, number];
      const mul = (a: C, b: C): C => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];
      const div = (a: C, b: C): C => { const d = b[0] ** 2 + b[1] ** 2; return [(a[0] * b[0] + a[1] * b[1]) / d, (a[1] * b[0] - a[0] * b[1]) / d]; };
      const z1: C = [Math.cos(w), -Math.sin(w)];
      const lowpass = div([c * (1 + z1[0]), c * z1[1]], [1 - (1 - 2 * c) * z1[0], -(1 - 2 * c) * z1[1]]);
      const highpass: C = [1 - lowpass[0], -lowpass[1]];
      const delay: C = [Math.cos(w * (SR / cutoff + 1)), -Math.sin(w * (SR / cutoff + 1))];
      const loop = mul([feedback * highpass[0], feedback * highpass[1]], delay);
      const h = div([scale * highpass[0], scale * highpass[1]], [1 - loop[0], -loop[1]]);
      return 20 * Math.log10(Math.hypot(h[0], h[1]));
    };
    const measured = async (hz: number) => {
      const [y] = await combFilter.render({ sampleRate: SR, input: [sine(2 * SR, hz, 0.02)], params: { cutoff, resonance, blend: 1, transpose: 0 } });
      const tail = y!.subarray(SR);
      const [re, im] = response(tail, hz, SR);
      return 20 * Math.log10((2 * Math.hypot(re, im)) / tail.length / 0.02);
    };
    for (const hz of [500, 900, 979.5, 989.5, 1000, 1250, 1500, 2000])
      expect({ hz, delta: Math.abs((await measured(hz)) - expected(hz)) < 0.05 }).toEqual({ hz, delta: true });
    expect(expected(989.5)).toBeGreaterThan(expected(1000) + 1); // the loop is 49 samples, not 48, plus the highpass lead
  });

  test('a reset silences the block from the next 64-sample boundary, and a ring does not come back', async () => {
    const input = [fixture('filters/comb_filter', 'reset').input![0]!];
    const params = fixture('filters/comb_filter', 'reset').json.params; // a low/high comb at 220 Hz, resonance 0.98
    const [ringing] = await combFilter.render({ sampleRate: SR, input, params });
    const [cut] = await renderWithResets(input, params, [1536]);
    const [late] = await renderWithResets(input, params, [1500]);
    expect(ringing!.subarray(1536).some((v) => Math.abs(v) > 0.01)).toBe(true);
    expect(cut!.subarray(1536).every((v) => v === 0)).toBe(true);
    expect(same(late!, cut!)).toBe(true);
  });

  test('a parameter event takes effect at the next 64-sample boundary', async () => {
    const input = [noise(512, 3, 0.5)];
    const [plain] = await combFilter.render({ sampleRate: SR, input });
    const [late] = await combFilter.render({ sampleRate: SR, input, events: [{ frame: 100, param: 'cutoff', value: 3000 }] });
    expect(same(late!.subarray(0, 128), plain!.subarray(0, 128))).toBe(true);
    expect(late![128]).not.toBe(plain![128]!);
  });
});
