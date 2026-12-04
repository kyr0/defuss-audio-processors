import { describe, expect, test } from 'bun:test';
import { dcFilter } from '../../src/filters/dc_filter.ts';
import { createEngine } from '../../src/offline.ts';
import { sampleSource } from '../../src/producers/sample_source.ts';
import { noise, same, sine, SR } from '../dsp.ts';
import { expectFixture, fixture } from '../vital.ts';

const f32 = Math.fround;
/** Vital's equal-power pan gain at pan 0, futils::panAmplitude: sqrt 2 * sin1(1/8) with sin1's polynomial, in float32. */
const CENTER = (() => {
  const a = f32(0.5 - 0.125);
  const q = f32(a * f32(8 + f32(a * -16)));
  return f32(f32(q * f32(0.776 + f32(Math.abs(q) * 0.224))) * f32(1.41421356237));
})();
const rms = (x: Float32Array) => Math.sqrt(x.reduce((e, v) => e + v * v, 0) / x.length);
const mono = (x: Float32Array, sampleRate = SR) => ({ sampleRate, channels: [x] });
/** The inputs the recordings ran with (tools/vital-oracle/cases/producers.cpp) where the spec's defaults, Vital's,
 * differ: level 1 (unity gain) and no loop. Every case here starts from them. */
const RECORDED = { level: 1, loop: 0 };
const play = (options: Parameters<typeof sampleSource.render>[0]) =>
  sampleSource.render({ ...options, params: { ...RECORDED, ...options.params } });

/** Frequency from the rising zero crossings in [from, to), interpolated linearly between samples. */
function hz(y: Float32Array, from: number, to: number): number {
  let count = 0, first = -1, last = -1;
  for (let i = from + 1; i < to; i++)
    if (y[i - 1]! < 0 && y[i]! >= 0) {
      const t = i - 1 + y[i - 1]! / (y[i - 1]! - y[i]!);
      if (first < 0) first = t;
      last = t;
      count++;
    }
  return ((count - 1) * SR) / (last - first);
}

describe('sample_source (Vital port)', () => {
  // Vital's arithmetic in Vital's order; the only libm call, powf for the transpose ratio, rounded the same in musl and
  // Apple's libm on every recorded transpose. Equal bit for bit.
  for (const name of ['unity_stereo', 'transpose_up', 'transpose_down', 'resample_44k', 'resample_96k', 'loop',
    'loop_octaves', 'bounce', 'bounce_once', 'random_start', 'pan_level', 'pitch_events'])
    test(`${name}: equals Vital's output`, async () => {
      const f = fixture('producers/sample_source', name);
      const { recordingFrames, recordingChannels, recordingRate, ...params } = f.json.params;
      const channels = f.input!.slice(0, recordingChannels).map((c) => c.slice(0, recordingFrames));
      const { frames, events } = f.json;
      const y = await play({ sampleRate: SR, frames, params, events, sample: { sampleRate: recordingRate!, channels } });
      await expectFixture(y, f, 0);
    });

  test('at its own rate and pitch it plays each recorded sample 3 samples late, times the pan gain, then holds', async () => {
    const x = noise(1000, 5, 0.5);
    const [y] = await play({ sampleRate: SR, frames: 1200, sample: mono(x) });
    // Catmull-Rom at t = 0 returns the sample itself, so the output is exact.
    expect([y![0], y![1], y![2]]).toEqual([0, 0, 0]);
    for (let i = 3; i <= 1000; i++) expect(y![i]).toBe(f32(CENTER * x[i - 3]!));
    for (let i = 1000; i < 1200; i++) expect(y![i]).toBe(f32(CENTER * x[997]!)); // Vital holds the third-to-last
    expect(Math.abs(CENTER - 1)).toBeLessThan(1.5e-3);
  });

  test('transpose and the recording rate set the pitch: 440 Hz * 2^(semitones / 12)', async () => {
    for (const [transpose, rate] of [[0, SR], [12, SR], [7, SR], [-12, SR], [0, 44100], [5, 96000]] as const) {
      const [y] = await play({
        sampleRate: SR, frames: 12000, params: { transpose }, sample: mono(sine(rate, 440, 0.5, rate), rate),
      });
      expect({ transpose, rate, hz: Math.abs(hz(y!, 200, 11000) - 440 * 2 ** (transpose / 12)) < 0.01 })
        .toEqual({ transpose, rate, hz: true });
    }
  });

  test('a tone moved a whole octave copy past the Nyquist frequency is filtered instead of aliased', async () => {
    // Read from the recording itself at a step of 4, a 9 kHz tone would alias to 12 kHz at full level. Within the top
    // octave of the copy read, Vital's scheme folds back (9 kHz at +23 measured -2 dB), so only whole octaves are checked.
    const gain = async (tone: number, transpose: number) => {
      const x = sine(SR, tone, 0.5);
      const [y] = await play({ sampleRate: SR, frames: 8000, params: { transpose, loop: 1 }, sample: mono(x) });
      return 20 * Math.log10(rms(y!.subarray(2000)) / rms(x));
    };
    expect(await gain(9000, 24)).toBeLessThan(-60); // 36 kHz: measured -61.3 dB
    expect(await gain(13000, 12)).toBeLessThan(-60); // 26 kHz: measured -68.0 dB
    expect(Math.abs(await gain(5000, 24))).toBeLessThan(1); // 20 kHz: measured -0.9 dB
    expect(Math.abs(await gain(9000, 12))).toBeLessThan(1); // 18 kHz: measured -0.1 dB
  });

  test('a loop at its own pitch repeats every recording length, the seam included', async () => {
    const x = noise(1000, 6, 0.5);
    const [y] = await play({ sampleRate: SR, frames: 5000, params: { loop: 1 }, sample: mono(x) });
    for (let i = 1000; i < 5000; i++) expect(y![i]).toBe(f32(CENTER * x[(i - 3) % 1000]!));
  });

  test('bounce without loop plays forward, backward, then silence', async () => {
    const n = 1000, x = noise(n, 7, 0.5);
    const [y] = await play({ sampleRate: SR, frames: 2 * n + 200, params: { bounce: 1 }, sample: mono(x) });
    for (let i = 3; i < n; i++) expect(y![i]).toBe(f32(CENTER * x[i - 3]!));
    for (let k = 0; k <= n - 2; k++) expect(y![n + k]).toBe(f32(CENTER * x[n - 2 - k]!));
    expect(y!.subarray(2 * n - 1).every((v) => v === 0)).toBe(true);
  });

  test('stereo recordings keep their channels; mono ones play on both', async () => {
    const left = noise(500, 8, 0.5), right = noise(500, 9, 0.5);
    const [l, r] = await play({ sampleRate: SR, frames: 400, sample: { sampleRate: SR, channels: [left, right] } });
    for (let i = 3; i < 400; i++) expect([l![i], r![i]]).toEqual([f32(CENTER * left[i - 3]!), f32(CENTER * right[i - 3]!)]);
    const [ml, mr] = await play({ sampleRate: SR, frames: 400, sample: mono(left) });
    expect(same(ml!, mr!)).toBe(true);
  });

  test('a note-on restarts playback at the next 64-sample boundary', async () => {
    const sample = mono(noise(3000, 10, 0.5));
    const [plain] = await play({ sampleRate: SR, frames: 2048, sample });
    const [y] = await play({ sampleRate: SR, frames: 2048, sample, events: [{ frame: 1000, param: 'noteOn', value: 1 }] });
    expect(same(y!.subarray(0, 1024), plain!.subarray(0, 1024))).toBe(true);
    expect(same(y!.subarray(1024), plain!.subarray(0, 1024))).toBe(true);
  });

  test('a reset event on a 64-sample boundary returns to a fresh instance, the recording kept', async () => {
    const sample = mono(noise(3000, 11, 0.5));
    const params = { ...RECORDED, transpose: 3, randomStart: 1, loop: 1 };
    const [fresh] = await play({ sampleRate: SR, frames: 1024, params, sample });
    const [y] = await play({ sampleRate: SR, frames: 2048, params, sample, events: [{ frame: 1024, reset: true }] });
    expect(same(y!.subarray(1024), fresh!)).toBe(true);
    expect(same(y!.subarray(0, 1024), fresh!)).toBe(true);
  });

  // The engine call the worklet makes for live.loadSample; e2e/consumer/page.mjs swaps a live node's recording.
  test('a recording loaded between process calls plays from the next frame at the kept position', async () => {
    const a = noise(3000, 14, 0.5), b = noise(3000, 15, 0.5);
    // 2^-4 s is 3,000 frames at 48 kHz exactly; one frame more does not fit.
    const engine = createEngine(sampleSource.spec, await sampleSource.load(), SR, 2, { ...RECORDED, loop: 1 }, 2 ** -4);
    engine.loadSample(mono(a));
    const y = new Float32Array(2800);
    const run = (frames: number) => {
      for (const end = engine.position + frames; engine.position < end; ) {
        const at = engine.position, n = Math.min(engine.block, end - at);
        engine.process(n);
        y.set(engine.outputs[0]!.subarray(0, n), at);
      }
    };
    run(700);
    expect(() => engine.loadSample(mono(new Float32Array(3001)))).toThrow(/channel 0 \(3001 frames\) does not fit the processor's capacity/);
    expect(() => engine.loadSample({ sampleRate: SR, channels: [b, b.subarray(1)] })).toThrow(/unequal length/);
    run(1000 - 700); // off the 64-sample grid
    engine.loadSample(mono(b));
    run(1800);
    for (let i = 3; i < 1000; i++) expect(y[i]).toBe(f32(CENTER * a[i - 3]!)); // the rejected ones left it playing
    for (let i = 1000; i < 2800; i++) expect(y[i]).toBe(f32(CENTER * b[i - 3]!));
  });

  test('any split into process calls gives the same samples, with a recording and events', async () => {
    const length = 5000;
    const sample = { sampleRate: 44100, channels: [noise(2000, 12, 0.5), noise(2000, 13, 0.5)] };
    const params = { ...RECORDED, loop: 1, bounce: 1, randomStart: 1 };
    const events = [
      { frame: 700, param: 'transpose', value: 9.5 },
      { frame: 1500, param: 'noteOn', value: 1 },
      { frame: 3001, param: 'pan', value: -0.7 },
    ];
    const whole = await play({ sampleRate: SR, frames: length, params, events, sample });
    const { spec } = sampleSource;
    const engine = createEngine(spec, await sampleSource.load(), SR, 2, params, 0.05);
    engine.loadSample(sample);
    for (const e of events) engine.schedule(e.frame, spec.params.findIndex((p) => p.name === e.param), e.value);
    const out = engine.outputs.map(() => new Float32Array(length));
    let seed = 7;
    for (let at = 0; at < length; ) {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      const n = Math.min(length - at, 1 + (seed % engine.block));
      engine.process(n);
      engine.outputs.forEach((b, c) => out[c]!.set(b.subarray(0, n), at));
      at += n;
    }
    whole.forEach((c, i) => expect(same(c, out[i]!)).toBe(true));
    expect(rms(whole[0]!)).toBeGreaterThan(0.1);
  });

  test('without a recording it outputs silence', async () => {
    const y = await play({ sampleRate: SR, frames: 512, params: { noteOn: 1 } });
    expect(y.every((c) => c.every((v) => v === 0))).toBe(true);
  });

  test('the capacity is sized to the recording when omitted', async () => {
    for (const rate of [22050, 44100, 48000, 96000])
      for (const frames of [1, 3, 4, 4097, 44101, 300001]) {
        const [y] = await play({ sampleRate: rate, frames: 1, sample: mono(new Float32Array(frames), SR) });
        expect(y!.length).toBe(1);
      }
  });

  test('bad recordings and too small a capacity are rejected', async () => {
    const x = new Float32Array(100);
    const render = (sample: { sampleRate: number; channels: Float32Array[] }, capacity?: number) =>
      play({ sampleRate: SR, frames: 64, sample, capacity });
    await expect(render({ sampleRate: SR, channels: [x, x, x] })).rejects.toThrow(/1 or 2 channels/);
    await expect(render({ sampleRate: SR, channels: [] })).rejects.toThrow(/1 or 2 channels/);
    await expect(render({ sampleRate: SR, channels: [x, new Float32Array(99)] })).rejects.toThrow(/equal length/);
    await expect(render({ sampleRate: 500, channels: [x] })).rejects.toThrow(/sample rate/);
    await expect(render({ sampleRate: SR, channels: [new Float32Array(SR + 1)] }, 1)).rejects.toThrow(/capacity/);
    await expect(render({ sampleRate: SR, channels: [x] }, 61)).rejects.toThrow(/maxLength/);
    await expect(dcFilter.render({ sampleRate: SR, input: [x], sample: mono(x) })).rejects.toThrow(/takes no sample/);
  });
});
