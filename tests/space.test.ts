/** Time and space (plans/01-existing-processors-20261210-bfd26955.md A6): decay times by Schroeder integration, the
 * gated reverb and the frozen send, and presses moved onto the grid. */
import { describe, expect, test } from 'bun:test';
import { gridFrame, TempoMap } from '../src/clock.ts';
import { defussReverb } from '../src/effects/defuss_reverb.ts';
import { reverb } from '../src/effects/reverb.ts';
import { sidechainGate } from '../src/effects/sidechain_gate.ts';
import { stutter } from '../src/effects/stutter.ts';
import { renderRack, type RackDoc } from '../src/rack.ts';
import { decayTime } from '../src/response.ts';
import { freezeEvents, gatedReverb, reverbSend } from '../src/stamps.ts';

const SR = 48000;
const processors = { 'effects/reverb': reverb, 'effects/sidechain_gate': sidechainGate, 'effects/stutter': stutter };
const impulse = (seconds: number) => { const x = new Float32Array(Math.round(seconds * SR)); x[0] = 0.5; return x; };
const rms = (x: Float32Array, a: number, b: number) => Math.sqrt(x.subarray(a, b).reduce((e, v) => e + v * v, 0) / (b - a));

describe('decayTime', () => {
  /** defuss_reverb's Classic Plate (Dattorro's network), wet only, without its Gain compensation. */
  const PLATE = { mode: 0, wet: 1, gainMatch: 0, preDelay: 0 };
  test('plate (defuss_reverb\'s Classic Plate): the T30 decay is its decay setting within 15% from 1 to 4 s', async () => {
    // Observed (2026-12-12): 1.034, 0.927 and 0.900 times the setting at 1, 2 and 4 s; 1.25 times at 0.5 s.
    for (const decay of [1, 2, 4]) {
      const x = impulse(10), [y] = await defussReverb.render({ sampleRate: SR, input: [x, x], params: { ...PLATE, decay } });
      expect(Math.abs(decayTime(y!, SR) / decay - 1)).toBeLessThan(0.15);
    }
  });
  test('reverb (Vital\'s): longer with a longer decay setting, 1.4 to 1.9 times it at 1 and 2 s', async () => {
    const times: number[] = [];
    for (const decay of [1, 2]) {
      const x = impulse(10), [y] = await reverb.render({ sampleRate: SR, input: [x, x], params: { decay, wet: 1 } });
      times.push(decayTime(y!, SR));
    }
    expect(times[1]!).toBeGreaterThan(times[0]!);
    for (const [k, decay] of [1, 2].entries()) {
      expect(times[k]! / decay).toBeGreaterThan(1.4);
      expect(times[k]! / decay).toBeLessThan(1.9);
    }
  });
  test('by band: a plate whose treble decays at a quarter above 2 kHz decays faster in the 4 kHz octave than in the 500 Hz one', async () => {
    const x = impulse(10), [y] = await defussReverb.render({ sampleRate: SR, input: [x, x], params: { ...PLATE, decay: 3, highRatio: 0.25, highHz: 2000 } });
    expect(decayTime(y!, SR, [2828, 5657])).toBeLessThan(0.8 * decayTime(y!, SR, [354, 707]));
  });
  test('NaN where the response never falls 35 dB', () => {
    expect(decayTime(new Float32Array(1000).fill(0.1), SR)).toBeNaN();
  });
});

describe('Gated Reverb and Reverb Send (stamps)', () => {
  /** A snare-like hit at 0.1 s: 30 ms of decaying noise. */
  const hit = (() => { const x = new Float32Array(SR); let s = 3; for (let i = 0; i < 1440; i++) x[4800 + i] = 0.8 * Math.exp(-i / 300) * ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32 - 0.5); return x; })();
  test('the gate keeps the room\'s tail for its hold and then cuts it: 0.5 s after the hit more than 40 dB under the ungated tail', async () => {
    const [gated] = await renderRack(gatedReverb.rack, { sampleRate: SR, processors, input: [hit, hit] });
    const open: RackDoc = { ...gatedReverb.rack, nodes: gatedReverb.rack.nodes.map((n) => (n.id === 'gate' ? { ...n, params: { ...(n.kind === 'processor' ? n.params : {}), range: 0 } } : n)) };
    const [tail] = await renderRack(open, { sampleRate: SR, processors, input: [hit, hit] });
    const wet = (y: Float32Array, a: number, b: number) => rms(y.map((v, i) => v - hit[i]!), a, b);
    // inside the hold (50 to 150 ms after the hit) the room sounds; 0.5 s after it, gated, it is gone
    expect(wet(gated!, 7200, 12000)).toBeGreaterThan(0.5 * wet(tail!, 7200, 12000));
    expect(20 * Math.log10(wet(gated!, 28800, 33600) / wet(tail!, 28800, 33600))).toBeLessThan(-40);
  });
  test('freeze holds the tail without growing and keeps new input out; the off events restore the send and the decay', async () => {
    const second = hit.map((v, i) => v + (i >= 33600 && i < 33600 + 1440 ? hit[i - 28800]! : 0)), long = new Float32Array(3 * SR);
    long.set(second);
    const events = freezeEvents(14400, true);
    const [frozen] = await renderRack(reverbSend.rack, { sampleRate: SR, processors, input: [long, long], events });
    const wet = frozen!.map((v, i) => v - long[i]!);
    const atFreeze = rms(wet, 14400, 19200), later = rms(wet, 96000, 100800);
    // frozen, 1.7 s on the tail is within 10 dB of its level at the freeze; unfrozen it has fallen by more than 25 dB (32 dB measured)
    const [free] = await renderRack(reverbSend.rack, { sampleRate: SR, processors, input: [long.map((v, i) => (i < 14400 ? v : 0)), long.map((v, i) => (i < 14400 ? v : 0))] });
    const freeWet = free!.map((v, i) => v - (i < 14400 ? long[i]! : 0));
    expect(20 * Math.log10(later / atFreeze)).toBeGreaterThan(-10);
    expect(20 * Math.log10(rms(freeWet, 96000, 100800) / rms(freeWet, 14400, 19200))).toBeLessThan(-25);
    expect(wet.every((v) => Math.abs(v) < 1)).toBe(true);
    // the second hit (at 0.7 s) does not reach the frozen room: the wet signal around it is the tail's level
    expect(rms(wet, 33600, 38400)).toBeLessThan(2 * atFreeze);
    expect(freezeEvents(0, false, { send: 0.3, decay: 2 }).map((e) => (e.kind === 'base' ? e.value : 0))).toEqual([0.3, 2]);
  });
});

describe('gridFrame and a quantized stutter', () => {
  const tempo = new TempoMap([{ beat: 0, bpm: 100 }]), sixteenth = Math.round((60 / 100 / 4) * SR); // 7200 frames
  test('the next, previous and nearest sixteenth at 100 BPM', () => {
    expect([gridFrame(tempo, SR, 7150, 0.25), gridFrame(tempo, SR, 7150, 0.25, 'previous'), gridFrame(tempo, SR, 7150, 0.25, 'nearest')]).toEqual([7200, 0, 7200]);
    expect([gridFrame(tempo, SR, 7200, 0.25), gridFrame(tempo, SR, 7200, 0.25, 'previous')]).toEqual([7200, 7200]);
    expect(gridFrame(tempo, SR, 100, 0.25, 'next', 1000)).toBe(1000);
    expect(sixteenth).toBe(7200);
  });
  test('a press 50 frames before a sixteenth, moved onto it, captures the click just after the line, not the one just before', async () => {
    // clicks 30 frames before and 30 frames after the line at 14400
    const x = new Float32Array(4 * sixteenth);
    x[14400 - 30] = 0.9;
    x[14400 + 30] = 0.5;
    const doc: RackDoc = { nodes: [{ id: 's', kind: 'processor', processor: 'effects/stutter', params: { bpm: 100, division: 3, fade: 0.0005 } }], audio: [{ from: 'input', to: 's' }, { from: 's', to: 'output' }] };
    const press = (frame: number) => renderRack(doc, { sampleRate: SR, processors, input: [x, x], events: [{ frame, kind: 'base', node: 's', param: 'active', value: 1 }] }).then(([y]) => y!);
    const quantized = await press(gridFrame(tempo, SR, 14400 - 50, 0.25)), early = await press(14400 - 50);
    // one sixteenth later the slice repeats: the quantized press repeats the 0.5 click, the early one the 0.9 click
    const repeat = (y: Float32Array, at: number) => Math.max(...Array.from(y.subarray(at - 40, at + 40)).map(Math.abs));
    expect(repeat(quantized, 14400 + 30 + sixteenth)).toBeCloseTo(0.5, 2);
    expect(Math.abs(quantized[14400 - 30 + sixteenth]!)).toBeLessThan(0.01);
    // the early press's on-switch fade (0.5 ms) still shades the click 20 frames after it
    expect(repeat(early, 14400 - 30 + sixteenth)).toBeGreaterThan(0.8);
  });
});
