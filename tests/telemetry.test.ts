/** Telemetry (plans/01-existing-processors-20261210-bfd26955.md A3: "true DSP meters", A5: "actual GR traces"): a
 * limiter's, a gate's, a sidechain compressor's and a multiband compressor's own gain reduction, read through a rack. */
import { describe, expect, test } from 'bun:test';
import { gate } from '../src/effects/gate.ts';
import { limiter, limiterLatency } from '../src/effects/limiter.ts';
import { multibandCompressor } from '../src/effects/multiband_compressor.ts';
import { sidechainCompressor } from '../src/effects/sidechain_compressor.ts';
import { PreparedRack, type RackDoc } from '../src/rack.ts';

const SR = 48000, BLOCK = 128;
const processors = { 'effects/limiter': limiter, 'effects/gate': gate };
const sine = (frames: number, hz: number, amplitude: number, from = 0) => Float32Array.from({ length: frames }, (_, i) => amplitude * Math.sin((2 * Math.PI * hz * (from + i)) / SR));
const one = (processor: string, params: Record<string, number> = {}): RackDoc => ({
  nodes: [{ id: 'p', kind: 'processor', processor, params }],
  audio: [{ from: 'input', to: 'p' }, { from: 'p', to: 'output' }],
});
/** Plays `x` (both channels) through `rack` in blocks; returns the output's left channel. */
function play(rack: PreparedRack, x: Float32Array): Float32Array {
  const y = new Float32Array(x.length), out = [new Float32Array(BLOCK), new Float32Array(BLOCK)];
  for (let f = 0; f < x.length; f += BLOCK) {
    const n = Math.min(BLOCK, x.length - f), block = x.subarray(f, f + n);
    rack.processInto([block, block], out, n);
    y.set(out[0]!.subarray(0, n), f);
  }
  return y;
}

describe('telemetry: limiter gain reduction (plan 01 A3)', () => {
  test('equals the largest reduction of the gain it applied to the output, read from output over delayed input', async () => {
    const rack = await PreparedRack.prepare(one('effects/limiter'), { sampleRate: SR, processors, maxBlockFrames: BLOCK });
    const x = sine(24000, 997, 1), y = play(rack, x), L = limiterLatency(SR, 0.005);
    let least = 1;
    for (let i = L; i < x.length; i++) if (Math.abs(x[i - L]!) > 0.1) least = Math.min(least, y[i]! / x[i - L]!);
    const { p } = rack.telemetry();
    expect(Math.abs(p!.gainReduction! - -20 * Math.log10(least))).toBeLessThan(0.01);
    expect(p!.gainReduction).toBeGreaterThan(0.9); // a 0 dBFS tone against the -1 dBTP ceiling
  });

  test('a read starts the reading again: a read with nothing processed is 0, and once the gain is back to 1 the reading is exactly 0', async () => {
    const rack = await PreparedRack.prepare(one('effects/limiter', { release: 0.01 }), { sampleRate: SR, processors, maxBlockFrames: BLOCK });
    play(rack, sine(9600, 997, 2));
    expect(rack.telemetry().p!.gainReduction).toBeGreaterThan(6);
    expect(rack.telemetry().p!.gainReduction).toBe(0);
    play(rack, sine(48000, 997, 0.1)); // the release runs out early in this second
    rack.telemetry();
    play(rack, sine(9600, 997, 0.1));
    expect(rack.telemetry().p!.gainReduction).toBe(0);
  });

  test('a tone under the ceiling reads 0, and only processors with readings are listed', async () => {
    const doc: RackDoc = { nodes: [{ id: 'g', kind: 'gain', gain: 1 }, { id: 'p', kind: 'processor', processor: 'effects/limiter' }], audio: [{ from: 'input', to: 'g' }, { from: 'g', to: 'p' }, { from: 'p', to: 'output' }] };
    const rack = await PreparedRack.prepare(doc, { sampleRate: SR, processors, maxBlockFrames: BLOCK });
    play(rack, sine(9600, 997, 0.5));
    expect(rack.telemetry()).toEqual({ p: { gainReduction: 0 } });
  });
});

describe('telemetry: gate gain reduction (plan 01 A5)', () => {
  const settled = async (amplitudeDb: number, params: Record<string, number>) => {
    const rack = await PreparedRack.prepare(one('effects/gate', { hold: 0.01, release: 0.05, ...params }), { sampleRate: SR, processors, maxBlockFrames: BLOCK });
    const a = 10 ** (amplitudeDb / 20);
    play(rack, sine(48000, 100, a));
    rack.telemetry(); // the first second, while the detector settles
    play(rack, sine(24000, 100, a, 48000));
    return rack.telemetry().p!.gainReduction!;
  };
  test('an expander 12 dB under the threshold at 2:1 reads 12 dB; an open gate 0; a closed gate its range', async () => {
    expect(Math.abs((await settled(-52, { mode: 1, ratio: 2 })) - 12)).toBeLessThan(0.05);
    expect(await settled(-20, {})).toBe(0);
    expect(await settled(-60, { range: -30 })).toBeCloseTo(30, 3);
  });
});

describe('telemetry: sidechain compressor gain reduction (plan 01 A5)', () => {
  test('a tone 18 dB over the threshold at 4:1 reads 13.5 dB, the detector\'s reduction, whatever the makeup', async () => {
    const read = async (makeup: number) => {
      const doc: RackDoc = { nodes: [{ id: 'p', kind: 'processor', processor: 'effects/sidechain_compressor', params: { source: 1, threshold: -24, ratio: 4, knee: 0, attack: 0, makeup } }], audio: [{ from: 'input', to: 'p' }, { from: 'p', to: 'output' }] };
      const rack = await PreparedRack.prepare(doc, { sampleRate: SR, processors: { 'effects/sidechain_compressor': sidechainCompressor }, maxBlockFrames: BLOCK });
      play(rack, sine(24000, 100, 10 ** (-6 / 20)));
      rack.telemetry(); // the onset, where the detector's highpass overshoots
      play(rack, sine(24000, 100, 10 ** (-6 / 20), 24000));
      return rack.telemetry().p!.gainReduction!;
    };
    expect(Math.abs((await read(0)) - 13.5)).toBeLessThan(0.01);
    expect(await read(6)).toBe(await read(0));
  });
});

describe('telemetry: multiband compressor band gains (plan 01 A5)', () => {
  const rackOf = (params: Record<string, number>) => PreparedRack.prepare(one('effects/multiband_compressor', params), { sampleRate: SR, processors: { 'effects/multiband_compressor': multibandCompressor }, maxBlockFrames: BLOCK });
  /** One band over the whole signal (enabledBands singleBand), no output gain, fully wet: the output is the detector
   * gain times the input, so the gain can be read back from the audio. Returns the readings of the second half second
   * and that half's smallest and largest output over input. */
  const single = async (amplitude: number, params: Record<string, number>) => {
    const rack = await rackOf({ enabledBands: 3, bandGain: 0, mix: 1, ...params });
    play(rack, sine(24000, 997, amplitude));
    rack.telemetry(); // the onset, while the envelopes settle and the mix ramps in
    const x = sine(24000, 997, amplitude, 24000), y = play(rack, x);
    let least = Infinity, most = 0;
    for (let i = 0; i < x.length; i++) {
      if (Math.abs(x[i]!) <= amplitude * 1e-3) continue;
      least = Math.min(least, y[i]! / x[i]!);
      most = Math.max(most, y[i]! / x[i]!);
    }
    return { read: rack.telemetry().p!, least, most };
  };
  test('compression above the upper threshold: bandGainReduction is the largest cut of the gain applied to the audio', async () => {
    const { read, least } = await single(1, { bandUpperThreshold: -24, bandUpperRatio: 0.5, bandLowerRatio: 0 });
    expect(Math.abs(read.bandGainReduction! - -20 * Math.log10(least))).toBeLessThan(0.01);
    expect(read.bandGainReduction).toBeGreaterThan(9); // about half of the 21 dB over the threshold
    expect(read.bandGainBoost).toBe(0);
  });
  test('upward compression below the lower threshold: bandGainBoost is the largest lift of the gain applied to the audio', async () => {
    const { read, most } = await single(10 ** (-60 / 20), { bandLowerThreshold: -36, bandLowerRatio: 0.5, bandUpperRatio: 0 });
    expect(Math.abs(read.bandGainBoost! - 20 * Math.log10(most))).toBeLessThan(0.01);
    expect(read.bandGainBoost).toBeGreaterThan(9);
    expect(read.bandGainReduction).toBe(0);
  });
  test('each band reads its own: a loud 40 Hz tone cuts the low band, a loud 8 kHz tone the high band, not the others', async () => {
    const read = async (hz: number) => {
      const rack = await rackOf({ lowLowerRatio: 0, bandLowerRatio: 0, highLowerRatio: 0 });
      play(rack, sine(24000, hz, 0.5));
      rack.telemetry();
      play(rack, sine(24000, hz, 0.5, 24000));
      return rack.telemetry().p!;
    };
    const low = await read(40), high = await read(8000);
    expect(low.lowGainReduction).toBeGreaterThan(6);
    expect(low.bandGainReduction).toBeLessThan(0.001);
    expect(low.highGainReduction).toBeLessThan(0.001);
    expect(high.highGainReduction).toBeGreaterThan(6);
    expect(high.lowGainReduction).toBeLessThan(0.001);
    expect(high.bandGainReduction).toBeLessThan(0.001);
  });
});
