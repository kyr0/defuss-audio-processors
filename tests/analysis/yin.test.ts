import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { render } from '../../src/offline.ts';
import { yin } from '../../src/analysis/yin.ts';
import { harmonic, noise, SR, yinReference } from '../dsp.ts';

const root = join(import.meta.dir, '../..');
const cents = (f: number, hz: number) => 1200 * Math.log2(f / hz);

// The direct SIMD difference function, built by the Makefile from the same sources with DAP_YIN_DIRECT=1.
const made = Bun.spawnSync(['make', '-s', 'tmp/yin-direct.wasm'], { cwd: root, stderr: 'pipe' });
if (made.exitCode !== 0) throw new Error(`make tmp/yin-direct.wasm failed: ${made.stderr}`);
const direct = { ...yin.spec, wasm: pathToFileURL(join(root, 'tmp/yin-direct.wasm')) };

describe('yin', () => {
  test('tones and harmonic tones from 82 Hz to 1.76 kHz land within 2 cents, with confidence above 0.99', async () => {
    for (const [hz, harmonics] of [[82.41, 1], [110, 5], [220, 1], [440, 5], [1000, 1], [1760, 3]] as const) {
      const [f, c] = await yin.render({ sampleRate: SR, input: [harmonic(SR / 4, hz, harmonics)] });
      for (const i of [4799, 8159, 11999]) {
        expect(Math.abs(cents(f![i]!, hz))).toBeLessThan(2);
        expect(c![i]!).toBeGreaterThan(0.99);
      }
    }
  });

  const len = 12000;
  const nz = noise(len, 5, 0.3);
  const signals: Record<string, Float32Array> = {
    'harmonic tone in noise': Float32Array.from(harmonic(len, 196, 3, 0.4), (v, i) => v + 0.1 * nz[i]!),
    glide: Float32Array.from({ length: len }, (_, i) => 0.5 * Math.sin(2 * Math.PI * (150 * i / SR + 300 * (i / SR) ** 2))),
    noise: nz,
  };
  for (const [build, spec] of [['FFT', yin.spec], ['direct SIMD', direct]] as const)
    for (const n of [512, 1024, 2048, 4096])
      test(`${build} difference function, window ${n}: equals a double-precision YIN at every analysis`, async () => {
        const fmin = Math.max(60, (2 * SR) / n);
        const params = { fmin, fmax: 2000, threshold: 0.15, hop: 0.02 };
        for (const [name, x] of Object.entries(signals)) {
          const [f, c] = await render(spec, { sampleRate: SR, input: [x], params, capacity: n / SR });
          for (let i = 959; i < len; i += 960) {
            const [rf, rc] = yinReference(x, i + 1, n, fmin, 2000, 0.15);
            expect({ name, i, f: Math.abs(f![i]! / rf - 1) < 1e-5, c: Math.abs(c![i]! - rc) < 1e-5 }).toEqual({ name, i, f: true, c: true });
          }
        }
      });

  test('a silent window gives 0 Hz and confidence 0', async () => {
    const [f, c] = await yin.render({ sampleRate: SR, input: [new Float32Array(4800)] });
    expect([f![4799], c![4799]]).toEqual([0, 0]);
  });

  test('outputs hold until every hop-th sample, which already carries the new analysis', async () => {
    const x = signals.glide!;
    const [f] = await yin.render({ sampleRate: SR, input: [x], params: { hop: 0.005 } });
    const changes = [...f!.keys()].filter((i) => i > 0 && f![i] !== f![i - 1]);
    expect(changes.length).toBeGreaterThan(30);
    expect(changes.every((i) => (i + 1) % 240 === 0)).toBe(true);
    expect(f!.subarray(0, 239).every((v) => v === 0)).toBe(true);
  });
});
