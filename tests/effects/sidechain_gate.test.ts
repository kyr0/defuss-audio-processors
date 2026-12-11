/** The keyed gate (plans/01-existing-processors-20261210-bfd26955.md A5, "a keyed 4-in/2-out wrapper"): the gate's
 * core on a key, and the gate's state readings. */
import { describe, expect, test } from 'bun:test';
import { gate } from '../../src/effects/gate.ts';
import { sidechainGate } from '../../src/effects/sidechain_gate.ts';
import { PreparedRack } from '../../src/rack.ts';
import { noise, rms, sine, SR } from '../dsp.ts';

const bursts = (n: number, every: number, length: number, level: number) => Float32Array.from({ length: n }, (_, i) => (i % every < length ? level * Math.sin(i * 0.3) : 0));

describe('sidechain_gate', () => {
  test('keyed by its own audio it renders bit for bit what the gate renders: gate and expander, key highpass, a glide', async () => {
    const l = bursts(24000, 6000, 2000, 0.5).map((v, i) => v + 0.001 * Math.sin(i * 0.01)), r = noise(24000, 2, 0.05);
    const settings: Record<string, number>[] = [{}, { threshold: -20, hold: 0.01, release: 0.02 }, { mode: 1, ratio: 3, keyHighpass: 300 }, { range: -30, attack: 0.005 }];
    for (const params of settings) {
      const events = [{ frame: 9000, param: 'release', value: 0.3 }];
      const [a, b] = await gate.render({ sampleRate: SR, input: [l, r], params, events });
      const [c, d] = await sidechainGate.render({ sampleRate: SR, input: [l, r, l, r], params, events });
      expect([a!.every((v, i) => Object.is(v, c![i])), b!.every((v, i) => Object.is(v, d![i]))]).toEqual([true, true]);
    }
  });
  test('the key opens the audio: a steady tone passes on each burst of the key and falls to the range between', async () => {
    const tone = sine(24000, 220, 0.5), key = bursts(24000, 6000, 1000, 0.5), silent = new Float32Array(24000);
    const [y] = await sidechainGate.render({ sampleRate: SR, input: [tone, tone, key, silent], params: { threshold: -20, hold: 0.005, release: 0.005, range: -40 } });
    const open = rms(y!, 6200, 6900) / rms(tone, 6200, 6900), closed = rms(y!, 9000, 11000) / rms(tone, 9000, 11000);
    expect(20 * Math.log10(open)).toBeGreaterThan(-0.1);
    expect(20 * Math.log10(closed)).toBeLessThan(-39);
  });
  test('its readings: open while the key is loud, holding while the hold keeps it open past the key, and the reduction', async () => {
    const rack = await PreparedRack.prepare({ nodes: [{ id: 'g', kind: 'processor', processor: 'effects/sidechain_gate', params: { threshold: -20, hold: 0.05 } }], audio: [{ from: 'input', to: 'g' }, { from: 'input', to: 'g', port: 'key' }, { from: 'g', to: 'output' }] }, { sampleRate: SR, processors: { 'effects/sidechain_gate': sidechainGate } });
    const out = [new Float32Array(128), new Float32Array(128)];
    const run = (x: Float32Array) => { for (let at = 0; at < x.length; at += 128) { const b = x.subarray(at, at + 128); rack.processInto([b, b], out, b.length); } return rack.telemetry().g!; };
    const quiet = run(new Float32Array(4800));
    const loud = run(new Float32Array(4800).fill(0.5)); // a steady key: no zero crossing for the hold to bridge
    const after = run(new Float32Array(1200)); // 25 ms: inside the 50 ms hold
    expect([quiet.open, quiet.holding, quiet.gainReduction! > 70]).toEqual([0, 0, true]);
    expect([loud.open, loud.holding]).toEqual([1, 0]);
    expect([after.open, after.holding]).toEqual([1, 1]);
  });
});

describe('gate readings (plan 01 A5)', () => {
  test('open and holding at the end of each process call', async () => {
    const rack = await PreparedRack.prepare({ nodes: [{ id: 'g', kind: 'processor', processor: 'effects/gate', params: { threshold: -20, hold: 0.05 } }], audio: [{ from: 'input', to: 'g' }, { from: 'g', to: 'output' }] }, { sampleRate: SR, processors: { 'effects/gate': gate } });
    const out = [new Float32Array(128), new Float32Array(128)];
    const run = (x: Float32Array) => { for (let at = 0; at < x.length; at += 128) { const b = x.subarray(at, at + 128); rack.processInto([b, b], out, b.length); } return rack.telemetry().g!; };
    expect([run(new Float32Array(2400)).open, run(sine(4800, 220, 0.5)).open, run(new Float32Array(1200)).holding]).toEqual([0, 1, 1]);
  });
});
