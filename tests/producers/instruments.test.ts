// The instruments of the defuss-va-synth package (src/producers/jl8000.ts, la303.ts, ls101.ts, vaccine_b.ts) as this
// package's producers (src/instrument.ts): their parameters are the package's, MIDI plays them offline on its frame, a
// cable's signal becomes the whole values it reaches, and the Vaccine B asks for the user's firmware. The package's
// own tests cover its engines; e2e/docs.ts plays them live.
import { describe, expect, test } from 'bun:test';
import { INSTRUMENTS } from 'defuss-va-synth';
import { isInstrument } from '../../src/instrument.ts';
import { jl8000 } from '../../src/producers/jl8000.ts';
import { la303 } from '../../src/producers/la303.ts';
import { ls101 } from '../../src/producers/ls101.ts';
import { vaccine_b } from '../../src/producers/vaccine_b.ts';
import { SR } from '../dsp.ts';
import { instruments } from '../modules.ts';

const peak = (x: Float32Array, from = 0, to = x.length) => x.subarray(from, to).reduce((m, v) => Math.max(m, Math.abs(v)), 0);
const note = (frame: number, key: number, length: number) => [
  { frame, bytes: Uint8Array.of(0x90, key, 100) }, { frame: frame + length, bytes: Uint8Array.of(0x80, key, 0) },
];

describe('the defuss-va-synth instruments', () => {
  test('each is a generator with the package\'s parameters, no Wasm module and no place in the shared module tests', async () => {
    const pairs = [[jl8000, INSTRUMENTS.jp8000], [la303, INSTRUMENTS.la303], [ls101, INSTRUMENTS.ls101], [vaccine_b, INSTRUMENTS['virus-b']]] as const;
    expect(instruments.map((p) => p.spec.name)).toEqual(['jl8000', 'la303', 'ls101', 'vaccine_b']);
    for (const [p, facade] of pairs) {
      expect(isInstrument(p)).toBe(true);
      expect({ inputs: p.spec.inputs, outputs: p.spec.outputs, wasm: p.spec.wasm }).toEqual({ inputs: 0, outputs: 2, wasm: undefined });
      expect(p.spec.params).toEqual(facade.spec.params.map(({ name, default: d, min, max, values }) => ({ name, default: d, min, max, ...(values ? { values } : {}) })));
      expect(p.label).toBe(facade.spec.label);
      await expect(p.load()).rejects.toThrow(/own engine/);
    }
    expect([jl8000.spec.params.length, la303.spec.params.length, ls101.spec.params.length, vaccine_b.spec.params.length]).toEqual([59, 8, 30, 197]);
  });

  for (const [p, key] of [[la303, 45], [ls101, 57], [jl8000, 57]] as const)
    test(`${p.spec.name}: a MIDI note sounds from its frame`, async () => {
      const [left, right] = await p.render({ sampleRate: SR, frames: SR / 2, midi: note(SR / 10, key, SR / 4) });
      expect(left!.length).toBe(SR / 2);
      expect(Math.max(peak(left!, 0, SR / 10), peak(right!, 0, SR / 10))).toBeLessThan(1e-6);
      expect(peak(left!, SR / 10, SR / 2)).toBeGreaterThan(0.02);
    }, 30_000);

  test('a parameter reaches the instrument: the LA-303 sounds another way with its cutoff open', async () => {
    const play = (cutoff: number) => la303.render({ sampleRate: SR, frames: SR / 4, params: { cutoff }, midi: note(0, 45, SR / 5) });
    const [[closed], [open]] = await Promise.all([play(10), play(120)]);
    let diff = 0;
    for (let i = 0; i < closed!.length; i++) diff = Math.max(diff, Math.abs(closed![i]! - open![i]!));
    expect(diff).toBeGreaterThan(0.01);
  });

  test('a cable\'s signal offline is the whole value it moves the parameter to, from the step it reaches it', async () => {
    // a quarter turn up from 20 is 51.75, which the instrument takes as 52, from the first step
    const frames = SR / 4, signal = new Float32Array(frames).fill(0.25), midi = note(0, 45, SR / 5);
    const [cabled] = await la303.render({ sampleRate: SR, frames, params: { cutoff: 20 }, modulation: { cutoff: { signal } }, midi });
    const [set] = await la303.render({ sampleRate: SR, frames, params: { cutoff: 20 }, events: [{ frame: 0, param: 'cutoff', value: 52 }], midi });
    expect(Array.from(cabled!)).toEqual(Array.from(set!));
  });

  test('a reset event silences a held note', async () => {
    const [left] = await la303.render({ sampleRate: SR, frames: SR / 2, midi: [{ frame: 0, bytes: Uint8Array.of(0x90, 45, 100) }], events: [{ frame: SR / 4, reset: true }] });
    expect(peak(left!, SR / 8, SR / 4)).toBeGreaterThan(0.02);
    expect(peak(left!, SR / 4 + SR / 10)).toBeLessThan(1e-3);
  });

  test('the Vaccine B needs the user\'s firmware; unknown parameters and inputs are refused', async () => {
    await expect(vaccine_b.render({ sampleRate: SR, frames: 128 })).rejects.toThrow(/needs your firmware image/);
    await expect(la303.render({ sampleRate: SR, frames: 128, params: { nope: 1 } })).rejects.toThrow(/unknown parameter "nope"/);
    await expect(la303.render({ sampleRate: SR, input: [new Float32Array(128)] })).rejects.toThrow(/takes no input/);
  });
});
