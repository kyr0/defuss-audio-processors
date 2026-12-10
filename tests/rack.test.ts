/** The headless rack (plans/01-existing-processors-20261210-bfd26955.md A3 and its first two scene fixtures): order,
 * delay compensation, bypass, audio-rate gain, events and the clocked kick and bass duck, rendered offline. */
import { describe, expect, test } from 'bun:test';
import { TempoMap } from '../src/clock.ts';
import { bakeCurve, evaluateCurve, lookupCurve, type Curve } from '../src/curve.ts';
import { pitchShifter, pitchShifterLatency } from '../src/effects/pitch_shifter.ts';
import { limiter, limiterLatency } from '../src/effects/limiter.ts';
import { clipperLatency } from '../src/effects/clipper.ts';
import { sidechainCompressor, sidechainLatency } from '../src/effects/sidechain_compressor.ts';
import { sine } from '../src/producers/sine.ts';
import { delayLine } from '../src/effects/delay_line.ts';
import { frequencyShifter } from '../src/effects/frequency_shifter.ts';
import { synthLfo } from '../src/modulators/synth_lfo.ts';
import { stepLevel, type StepPattern } from '../src/steps.ts';
import { PreparedRack, renderRack, type RackDoc } from '../src/rack.ts';

const SR = 48000;
const processors = { 'effects/pitch_shifter': pitchShifter, 'effects/limiter': limiter, 'effects/sidechain_compressor': sidechainCompressor, 'producers/sine': sine };
const peakOf = (x: Float32Array) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);

/** Scene 2 of plan 01: impulses through a dry branch and an inverted pitch_shifter branch at 0 st. */
function parallel(bypass = false): RackDoc {
  return {
    nodes: [{ id: 'pitch', kind: 'processor', processor: 'effects/pitch_shifter', bypass }, { id: 'invert', kind: 'gain', gain: -1 }],
    audio: [{ from: 'input', to: 'output' }, { from: 'input', to: 'pitch' }, { from: 'pitch', to: 'invert' }, { from: 'invert', to: 'output' }],
  };
}
const impulses = () => {
  const x = new Float32Array(24000);
  x[211] = 0.25;
  x[12030] = 0.25;
  return [x, x.slice()];
};

describe('rack: delay compensation (scene 2)', () => {
  test('the pitch shifter reports 2047 frames at 48 kHz, and the rack the same', async () => {
    expect(pitchShifterLatency(SR)).toBe(2047);
    const rack = await PreparedRack.prepare(parallel(), { sampleRate: SR, processors });
    expect(rack.outputLatencyFrames).toBe(2047);
  });

  test('a dry branch and an inverted pitch branch at 0 st cancel, tail flushed', async () => {
    const [left] = await renderRack(parallel(), { sampleRate: SR, processors, input: impulses(), tail: 0.1 });
    expect(left!.length).toBe(24000 + 4800);
    expect(peakOf(left!)).toBeLessThan(2e-6);
  });

  test('without compensation the residual shows both impulses twice, 2047 frames apart', async () => {
    const [left] = await renderRack(parallel(), { sampleRate: SR, processors, input: impulses(), tail: 0.1, compensate: false });
    const loud = [...left!.keys()].filter((i) => Math.abs(left![i]!) > 0.1);
    expect(loud).toEqual([211, 211 + 2047, 12030, 12030 + 2047]);
  });

  test('a bypassed branch keeps its latency: the null holds exactly', async () => {
    const [left] = await renderRack(parallel(true), { sampleRate: SR, processors, input: impulses(), tail: 0.1 });
    expect(peakOf(left!)).toBe(0);
  });

  test('bypass switched during playback keeps the timeline: the null holds across the switch', async () => {
    const [left] = await renderRack(parallel(), {
      sampleRate: SR, processors, input: impulses(), tail: 0.1,
      events: [{ frame: 6000, kind: 'bypass', node: 'pitch', on: true }, { frame: 18000, kind: 'bypass', node: 'pitch', on: false }],
    });
    expect(peakOf(left!)).toBeLessThan(2e-6);
  });
});

describe('declared latencies', () => {
  // an impulse well below every threshold passes the limiter and the compressor unchanged, only delayed
  const delayed = (x: Float32Array) => x.findIndex((v) => v !== 0);
  const impulse = () => { const x = new Float32Array(4096); x[100] = 0.1; return x; };
  test('the plan\'s ground truth at 48 kHz: limiter 240 frames with 5 ms of capacity and 11 at the least, pitch shifter 2047, clipper 48', () => {
    expect(limiterLatency(48000, 0.005)).toBe(240);
    expect(limiterLatency(48000, 0)).toBe(11);
    expect(pitchShifterLatency(48000)).toBe(2047);
    expect(clipperLatency(48000, { safety: 1, oversampling: 2 })).toBe(48);
  });
  for (const [rate, lookahead] of [[44100, 0.005], [48000, 0.0123], [96000, 0.001], [192000, 0.00001]] as const)
    test(`limiter at ${rate} Hz with ${lookahead} s: the declared latency is the measured delay`, async () => {
      const [out] = await limiter.render({ sampleRate: rate, input: [impulse(), impulse()], capacity: lookahead, tail: 0.05 });
      expect(delayed(out!) - 100).toBe(limiterLatency(rate, lookahead));
      expect(limiter.spec.latency!(rate, {}, lookahead)).toBe(limiterLatency(rate, lookahead));
    });
  for (const lookahead of [0, 0.0005, 0.005, 0.01])
    test(`sidechain_compressor with lookahead ${lookahead} s: the declared latency is the measured delay`, async () => {
      const silence = new Float32Array(4096);
      const [out] = await sidechainCompressor.render({ sampleRate: SR, input: [impulse(), impulse(), silence, silence], params: { lookahead }, tail: 0.05 });
      expect(delayed(out!) - 100).toBe(sidechainLatency(SR, lookahead));
    });
});

describe('rack: compile', () => {
  const bad: [string, RackDoc][] = [
    ['a cycle', { nodes: [{ id: 'a', kind: 'gain' }, { id: 'b', kind: 'gain' }], audio: [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }] }],
    ['an unknown processor', { nodes: [{ id: 'a', kind: 'processor', processor: 'effects/nope' }], audio: [] }],
    ['a key into a node without one', { nodes: [{ id: 'a', kind: 'gain' }], audio: [{ from: 'input', to: 'a', port: 'key' }] }],
    ['an unknown parameter', { nodes: [{ id: 'a', kind: 'processor', processor: 'effects/limiter' }], audio: [], mod: [{ from: 'input', to: 'a', param: 'nope', amount: 1 }] }],
    ['two nodes of one id', { nodes: [{ id: 'a', kind: 'gain' }, { id: 'a', kind: 'gain' }], audio: [] }],
    ['a cable into the input', { nodes: [{ id: 'a', kind: 'gain' }], audio: [{ from: 'a', to: 'input' }] }],
  ];
  for (const [name, doc] of bad) test(`refuses ${name}`, async () => {
    await expect(PreparedRack.prepare(doc, { sampleRate: SR, processors })).rejects.toThrow(RangeError);
  });

  test('a refused cycle is named node by node, the nodes behind it left out', async () => {
    const doc: RackDoc = {
      nodes: ['a', 'b', 'c', 'd', 'tail'].map((id) => ({ id, kind: 'gain' as const })),
      audio: [{ from: 'input', to: 'a' }, { from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'c', to: 'd' }, { from: 'd', to: 'b' }, { from: 'd', to: 'tail' }, { from: 'tail', to: 'output' }],
    };
    await expect(PreparedRack.prepare(doc, { sampleRate: SR, processors })).rejects.toThrow('a cycle without delay: b to c to d to b');
    const viaMod: RackDoc = { nodes: [{ id: 'x', kind: 'gain' }, { id: 'y', kind: 'gain' }], audio: [{ from: 'x', to: 'y' }], mod: [{ from: 'y', to: 'x', param: 'gain', amount: 0.5 }] };
    await expect(PreparedRack.prepare(viaMod, { sampleRate: SR, processors })).rejects.toThrow('a cycle without delay: x to y to x');
  });

  test('a key arrives with the program: the compressor sees its key on the program frame', async () => {
    // the program passes the limiter (latency L); the key comes straight from the input and is delayed by L to meet it
    const rack = await PreparedRack.prepare({
      nodes: [{ id: 'lim', kind: 'processor', processor: 'effects/limiter' }, { id: 'sc', kind: 'processor', processor: 'effects/sidechain_compressor' }],
      audio: [{ from: 'input', to: 'lim' }, { from: 'lim', to: 'sc' }, { from: 'input', to: 'sc', port: 'key' }, { from: 'sc', to: 'output' }],
    }, { sampleRate: SR, processors });
    expect(rack.outputLatencyFrames).toBe(limiter.spec.latency!(SR, {}, limiter.spec.capacity!.default));
  });
});

describe('rack: audio-rate gain', () => {
  test('an oscillator moves a gain per sample: the output is the product, with no 64-frame steps', async () => {
    const n = 8192, carrier = Float32Array.from({ length: n }, (_, i) => Math.sin((2 * Math.PI * 6000 * i) / SR));
    const mod = Float32Array.from({ length: n }, (_, i) => Math.sin((2 * Math.PI * 1000 * i) / SR));
    const [left] = await renderRack({
      nodes: [{ id: 'g', kind: 'gain', gain: 0.5 }],
      audio: [{ from: 'input', to: 'g' }, { from: 'g', to: 'output' }],
      mod: [{ from: 'input', channel: 1, to: 'g', param: 'gain', amount: 0.5, range: { min: 0, max: 1, scale: { kind: 'linear' } } }],
    }, { sampleRate: SR, processors, input: [carrier, mod] });
    let worst = 0;
    for (let i = 0; i < n; i++) worst = Math.max(worst, Math.abs(left![i]! - carrier[i]! * (0.5 + 0.5 * mod[i]!)));
    expect(worst).toBeLessThan(1e-6);
  });

  test('a base change after a latency lands with its audio', async () => {
    const x = new Float32Array(12000).fill(0.5);
    const [left] = await renderRack({
      nodes: [{ id: 'pitch', kind: 'processor', processor: 'effects/pitch_shifter', bypass: true }, { id: 'g', kind: 'gain', glide: 0 }],
      audio: [{ from: 'input', to: 'pitch' }, { from: 'pitch', to: 'g' }, { from: 'g', to: 'output' }],
    }, { sampleRate: SR, processors, input: [x, x], events: [{ frame: 5000, kind: 'base', node: 'g', param: 'gain', value: 0 }] });
    expect([left![4999], left![5000]]).toEqual([0.5, 0]);
  });

  test('a batch a node queue cannot take is refused whole', async () => {
    const rack = await PreparedRack.prepare({ nodes: [{ id: 'lim', kind: 'processor', processor: 'effects/limiter' }], audio: [] }, { sampleRate: SR, processors });
    const many = Array.from({ length: 1025 }, (_, i) => ({ frame: i, kind: 'base' as const, node: 'lim', param: 'gain', value: 0 }));
    expect(rack.enqueue(many)).toBe(false);
    expect(rack.enqueue(many.slice(0, 1024))).toBe(true);
  });
});

describe('rack: kick and bass duck on the clock (scene 1)', () => {
  const duck: Curve = {
    format: 'defuss-curve', version: 1, domain: 'unipolar', rate: { beats: 1 },
    points: [{ id: 'a', x: 0, y: 0, segment: 'power', power: -3 }, { id: 'b', x: 0.75, y: 1, segment: 'hold' }],
  };
  const doc: RackDoc = {
    nodes: [{ id: 'bass', kind: 'processor', processor: 'producers/sine', params: { note: 45, level: -6 } }, { id: 'duck', kind: 'curve', curve: duck }, { id: 'g', kind: 'gain', gain: 0.2, glide: 0 }],
    audio: [{ from: 'input', to: 'output' }, { from: 'bass', to: 'g' }, { from: 'g', to: 'output' }],
    mod: [{ from: 'duck', to: 'g', param: 'gain', amount: 0.8, range: { min: 0, max: 1, scale: { kind: 'linear' } } }],
  };
  const kick = () => {
    const x = new Float32Array(96000);
    for (const f of [0, 24000, 48000, 72000]) x[f] = 1;
    return [x, x.slice()];
  };

  const check = async (events: Parameters<typeof renderRack>[1]['events'], beatAt: (n: number) => number, baseAt: (n: number) => number) => {
    const [left] = await renderRack(doc, { sampleRate: SR, processors, input: kick(), events });
    const [bass] = await sine.render({ sampleRate: SR, frames: 96000, params: { note: 45, level: -6 } });
    const gain = (n: number) => Math.min(1, Math.max(0, baseAt(n) + 0.8 * evaluateCurve(duck, beatAt(n))));
    let worst = 0;
    for (let n = 0; n < 96000; n++) worst = Math.max(worst, Math.abs(left![n]! - ((n % 24000 === 0 ? 1 : 0) + bass![n]! * gain(n))));
    expect(worst).toBeLessThan(2e-5);
    return gain;
  };

  test('the duck sits on every kick and recovers before the next', async () => {
    const gain = await check([{ frame: 0, kind: 'play' }], (n) => n / 24000, () => 0.2);
    for (const f of [0, 24000, 48000, 72000]) expect(gain(f)).toBeCloseTo(0.2, 12);
    for (const f of [23999, 47999, 71999]) expect(gain(f)).toBe(1);
  });

  test('a loop from beat 2 and a same-frame base change and seek', async () => {
    await check([
      { frame: 0, kind: 'seek', beat: 2 }, { frame: 0, kind: 'play' }, { frame: 0, kind: 'loop', loop: { start: 2, end: 4 } },
      { frame: 60000, kind: 'base', node: 'g', param: 'gain', value: 0.5 }, { frame: 60000, kind: 'seek', beat: 0 },
    ], (n) => (n < 60000 ? 2 + (n % 48000) / 24000 : (n - 60000) / 24000), (n) => (n < 60000 ? 0.2 : 0.5));
  });
});

describe('rack: a step pattern gates a pad (trance gate)', () => {
  test('the gain follows the pattern on the clock, frame for frame', async () => {
    const pattern: StepPattern = { format: 'defuss-steps', version: 1, division: 0.25, length: 0.5, seed: 1,
      steps: [{ level: 1 }, { level: 0.5, ratchet: 2 }, { level: 1, probability: 0.5 }, { level: 0.8, slew: 0.3 }] };
    const pad = new Float32Array(48000).fill(0.5);
    const [left] = await renderRack({
      nodes: [{ id: 'steps', kind: 'steps', pattern }, { id: 'g', kind: 'gain', gain: 0 }],
      audio: [{ from: 'input', to: 'g' }, { from: 'g', to: 'output' }],
      mod: [{ from: 'steps', to: 'g', param: 'gain', amount: 1, range: { min: 0, max: 1, scale: { kind: 'linear' } } }],
    }, { sampleRate: SR, processors, input: [pad, pad], events: [{ frame: 0, kind: 'play' }] });
    let worst = 0;
    const map = new TempoMap([{ beat: 0, bpm: 120 }]); // the clock's own beat, so edges fall on the same frames
    for (let n = 0; n < 48000; n++) worst = Math.max(worst, Math.abs(left![n]! - 0.5 * Math.fround(stepLevel(pattern, map.beatAt(n / SR) / 0.25))));
    expect(worst).toBeLessThan(1e-7);
  });
});

describe('rack: parameters synced to the tempo (plan 01 A6)', () => {
  const synced = { 'effects/delay_line': delayLine, 'modulators/synth_lfo': synthLfo };
  const impulseAt = (...frames: number[]) => { const x = new Float32Array(200000); for (const f of frames) x[f] = 1; return [x, x.slice()]; };
  const echo = (doc: RackDoc, input: Float32Array[]) => renderRack(doc, { sampleRate: SR, processors: synced, input, events: [{ frame: 0, kind: 'play' }] });
  const peaks = (x: Float32Array) => [...x.keys()].filter((i) => Math.abs(x[i]!) > 0.5);

  test('stopped, the tempo is the playhead\'s: the step to 60 BPM at beat 4 never comes', async () => {
    const doc: RackDoc = {
      nodes: [{ id: 'd', kind: 'processor', processor: 'effects/delay_line', sync: { time: { beats: 0.75 } } }],
      audio: [{ from: 'input', to: 'd' }, { from: 'd', to: 'output' }],
      tempo: [{ beat: 0, bpm: 120 }, { beat: 4, bpm: 60 }],
    };
    const [left] = await renderRack(doc, { sampleRate: SR, processors: synced, input: impulseAt(120000) });
    expect(peaks(left!)).toEqual([120000 + 0.375 * SR]);
  });

  test('at 120 BPM a dotted eighth is 375 ms; after a step to 60 BPM it is 750 ms', async () => {
    const doc: RackDoc = {
      nodes: [{ id: 'd', kind: 'processor', processor: 'effects/delay_line', sync: { time: { beats: 0.75 } } }],
      audio: [{ from: 'input', to: 'd' }, { from: 'd', to: 'output' }],
      tempo: [{ beat: 0, bpm: 120 }, { beat: 4, bpm: 60 }], // beat 4 is 2 s in, frame 96000
    };
    const [left] = await echo(doc, impulseAt(1000, 120000));
    expect(peaks(left!)).toEqual([1000 + 0.375 * SR, 120000 + 0.75 * SR]);
  });

  test('in Hz: an LFO synced to one beat at 120 BPM runs at 2 Hz, sample for sample as one set to 2 Hz', async () => {
    const lfo = (node: object): RackDoc => ({ nodes: [{ id: 'l', kind: 'processor', processor: 'modulators/synth_lfo', ...node }], audio: [{ from: 'l', to: 'output' }] });
    const [a] = await renderRack(lfo({ params: { sync: 0 }, sync: { frequency: { beats: 1, unit: 'Hz' } } }), { sampleRate: SR, processors: synced, frames: SR });
    const [b] = await renderRack(lfo({ params: { sync: 0, frequency: 2 } }), { sampleRate: SR, processors: synced, frames: SR });
    expect(a!.every((v, i) => v === b![i])).toBe(true);
  });

  test('a synced parameter is not also set, nor moved by a base event; beats must be positive', async () => {
    const node = (extra: object) => ({ nodes: [{ id: 'd', kind: 'processor' as const, processor: 'effects/delay_line', ...extra }], audio: [] });
    expect(PreparedRack.prepare(node({ params: { time: 1 }, sync: { time: { beats: 1 } } }), { sampleRate: SR, processors: synced })).rejects.toThrow('both set and synced');
    expect(PreparedRack.prepare(node({ sync: { time: { beats: 0 } } }), { sampleRate: SR, processors: synced })).rejects.toThrow('beats above 0');
    const rack = await PreparedRack.prepare(node({ sync: { time: { beats: 1 } } }), { sampleRate: SR, processors: synced });
    expect(() => rack.enqueue([{ frame: 0, kind: 'base', node: 'd', param: 'time', value: 1 }])).toThrow('follows the tempo');
  });
});

describe('rack: a midi node (plan 01 A8)', () => {
  const unit = { min: 0, max: 1, scale: { kind: 'linear' as const } };
  test('its gate opens a gain on the note-on frame and closes it on the note-off frame, in any block split', async () => {
    const pad = new Float32Array(8000).fill(0.5);
    const doc: RackDoc = {
      nodes: [{ id: 'keys', kind: 'midi', filter: { channel: 0 } }, { id: 'g', kind: 'gain', gain: 0 }],
      audio: [{ from: 'input', to: 'g' }, { from: 'g', to: 'output' }],
      mod: [{ from: 'keys', channel: 0, to: 'g', param: 'gain', amount: 1, range: unit }],
    };
    const events = [{ frame: 1000, kind: 'midi' as const, node: 'keys', data: [0x90, 60, 100] }, { frame: 1500, kind: 'midi' as const, node: 'keys', data: [0x91, 62, 100] },
      { frame: 3001, kind: 'midi' as const, node: 'keys', data: [0x80, 60, 0] }, { frame: 5000, kind: 'midi' as const, node: 'keys', data: [0x90, 61, 90] }, { frame: 6000, kind: 'reset' as const, node: 'keys' }];
    for (const maxBlockFrames of [256, 37]) {
      const [left] = await renderRack(doc, { sampleRate: SR, processors, input: [pad, pad], events, maxBlockFrames });
      const open = [...left!.keys()].filter((i) => left![i] !== 0);
      expect(open).toEqual([...Array.from({ length: 2001 }, (_, k) => 1000 + k), ...Array.from({ length: 1000 }, (_, k) => 5000 + k)]);
    }
  });

  test('its note tracks the keys: from a base of note 0, a range of 0 to 127 sets a sine\'s note to the key played', async () => {
    const doc = (note: { note?: number; base?: number }): RackDoc => ({ nodes: [{ id: 'keys', kind: 'midi' }, { id: 'osc', kind: 'processor', processor: 'producers/sine', params: { level: -6, note: note.note ?? note.base ?? 0 } }], audio: [{ from: 'osc', to: 'output' }],
      mod: 'note' in note ? [] : [{ from: 'keys', channel: 1, to: 'osc', param: 'note', amount: 1, range: { min: 0, max: 127, scale: { kind: 'linear' } } }] });
    const [tracked] = await renderRack(doc({ base: 0 }), { sampleRate: SR, processors, frames: 4800, events: [{ frame: 0, kind: 'midi', node: 'keys', data: [0x90, 69, 100] }] });
    // the cable takes the note from the frame before each 64-frame step: from frame 64 on the sine plays A4, 440 Hz
    const crossings = (x: Float32Array, from: number) => { let k = 0; for (let i = from + 1; i < x.length; i++) if ((x[i - 1]! < 0) !== (x[i]! < 0)) k++; return k; };
    const [fixed] = await renderRack(doc({ note: 69 }), { sampleRate: SR, processors, frames: 4800 });
    expect(Math.abs(crossings(tracked!, 64) - crossings(fixed!, 64))).toBeLessThanOrEqual(1);
    expect(Math.abs(crossings(tracked!, 64) / 2 / ((4800 - 64) / SR) - 440)).toBeLessThan(10);
  });

  test('midi events go to midi nodes only, with bytes 0 to 255', async () => {
    const rack = await PreparedRack.prepare({ nodes: [{ id: 'keys', kind: 'midi' }, { id: 'g', kind: 'gain' }], audio: [] }, { sampleRate: SR, processors });
    expect(() => rack.enqueue([{ frame: 0, kind: 'midi', node: 'g', data: [0x90, 60, 1] }])).toThrow('midi only a midi node');
    expect(() => rack.enqueue([{ frame: 0, kind: 'midi', node: 'keys', data: [0x90, 300, 1] }])).toThrow('bytes 0 to 255');
    expect(() => rack.enqueue([{ frame: 0, kind: 'bypass', node: 'keys', on: true }])).toThrow('a midi node takes midi and reset');
  });
});

describe('rack: meters (plan 01 A3 telemetry)', () => {
  test('each node\'s output peaks since the last read, the rack\'s input and output included; a read starts the next', async () => {
    const rack = await PreparedRack.prepare({ nodes: [{ id: 'g', kind: 'gain', gain: -0.5 }], audio: [{ from: 'input', to: 'g' }, { from: 'g', to: 'output' }] }, { sampleRate: SR, processors });
    const left = Float32Array.from({ length: 256 }, (_, i) => (i === 100 ? -0.8 : 0.1)), right = new Float32Array(256).fill(0.25);
    const out = [new Float32Array(256), new Float32Array(256)];
    rack.processInto([left, right], out, 256);
    expect(rack.meters()).toEqual({ input: [Math.fround(0.8), 0.25], g: [Math.fround(0.4), 0.125], output: [Math.fround(0.4), 0.125] });
    rack.processInto([right, right], out, 128);
    expect(rack.meters()).toEqual({ input: [0.25, 0.25], g: [0.125, 0.125], output: [0.125, 0.125] });
    expect(rack.meters()).toEqual({ input: [0, 0], g: [0, 0], output: [0, 0] });
  });
});

describe('rack: curve sync modes (plan 01 A2)', () => {
  // rises from 0 to 1 over the first half of its cycle and holds 1 to the end
  const rise = (rate: Curve['rate']): Curve => ({ format: 'defuss-curve', version: 1, domain: 'unipolar', rate, points: [{ id: 'a', x: 0, y: 0, segment: 'line' }, { id: 'b', x: 0.5, y: 1, segment: 'hold' }] });
  const baked = bakeCurve(rise({ hz: 10 }), 1e-5);
  /** The curve node's left output over `frames` frames, through a probe: a gain node of 0 with the curve as its cable. */
  const signal = async (sync: 'project' | 'free' | 'oneshot', events: object[], rate: Curve['rate'] = { hz: 10 }, frames = 20000) => {
    const ones = new Float32Array(frames).fill(1);
    const [left] = await renderRack({
      nodes: [{ id: 'c', kind: 'curve', curve: rise(rate), sync }, { id: 'g', kind: 'gain', gain: 0 }],
      audio: [{ from: 'input', to: 'g' }, { from: 'g', to: 'output' }],
      mod: [{ from: 'c', to: 'g', param: 'gain', amount: 1, range: { min: 0, max: 1, scale: { kind: 'linear' } } }],
    }, { sampleRate: SR, processors, input: [ones, ones], events: events as never });
    return left!;
  };
  const worst = (x: Float32Array, want: (k: number) => number, from = 0, to = x.length) => {
    let e = 0;
    for (let k = from; k < to; k++) e = Math.max(e, Math.abs(x[k]! - want(k)));
    return e;
  };

  test('free runs on the stream clock: a seek leaves it alone, where a project curve jumps with the playhead', async () => {
    const events = [{ frame: 0, kind: 'play' }, { frame: 2000, kind: 'seek', beat: 5.3 }];
    expect(worst(await signal('free', events), (k) => lookupCurve(baked, (k * 10) / SR))).toBeLessThan(1e-5);
    expect(worst(await signal('project', events), (k) => lookupCurve(baked, (k * 10) / SR), 2000)).toBeGreaterThan(0.1);
  });

  test('free in beats advances at each frame\'s tempo, also with the transport stopped: one beat at 120 BPM is 2 Hz', async () => {
    const twoHz = bakeCurve(rise({ hz: 2 }), 1e-5);
    expect(worst(await signal('free', [], { beats: 1 }), (k) => lookupCurve(twoHz, (k * 2) / SR))).toBeLessThan(1e-5);
  });

  test('one-shot waits for its trigger, plays once and holds the end; a second trigger plays it again', async () => {
    const x = await signal('oneshot', [{ frame: 1000, kind: 'trigger', node: 'c' }, { frame: 12000, kind: 'trigger', node: 'c' }]);
    const want = (k: number) => (k < 1000 ? 0 : k < 1000 + 4800 ? lookupCurve(baked, ((k - 1000) * 10) / SR) : k < 12000 ? 1 : k < 12000 + 4800 ? lookupCurve(baked, ((k - 12000) * 10) / SR) : 1);
    expect(worst(x, want)).toBeLessThan(1e-5);
    expect(x[1000 + 4800 + 10]).toBe(1);
  });

  test('a trigger goes to a free or one-shot curve only', async () => {
    const rack = await PreparedRack.prepare({ nodes: [{ id: 'c', kind: 'curve', curve: rise({ hz: 1 }) }], audio: [] }, { sampleRate: SR, processors });
    expect(() => rack.enqueue([{ frame: 0, kind: 'trigger', node: 'c' }])).toThrow('only a free or one-shot curve');
  });
});

describe('rack: curve edits on a frame (plan 01 A2)', () => {
  const unit = { min: 0, max: 1, scale: { kind: 'linear' as const } };
  /** 100 points: a staircase of 100 levels over the cycle. */
  const stairs: Curve = { format: 'defuss-curve', version: 1, domain: 'unipolar', rate: { hz: 7 }, points: Array.from({ length: 100 }, (_, k) => ({ id: `p${k}`, x: k / 100, y: ((k * 37) % 100) / 100, segment: 'hold' as const })) };
  const smooth: Curve = { format: 'defuss-curve', version: 1, domain: 'unipolar', rate: { hz: 7 }, points: [{ id: 'a', x: 0, y: 0.2, segment: 'line' }, { id: 'b', x: 0.5, y: 0.9, segment: 'line' }] };
  const play = async (curve: Curve, sync: 'project' | 'free', events: object[] = []) => {
    const ones = new Float32Array(12000).fill(1);
    const [left] = await renderRack({
      nodes: [{ id: 'c', kind: 'curve', curve, sync }, { id: 'g', kind: 'gain', gain: 0 }],
      audio: [{ from: 'input', to: 'g' }, { from: 'g', to: 'output' }],
      mod: [{ from: 'c', to: 'g', param: 'gain', amount: 1, range: unit }],
    }, { sampleRate: SR, processors, input: [ones, ones], events: [{ frame: 0, kind: 'play' }, ...events] as never });
    return left!;
  };

  test('a 100-point edit is heard whole on its frame: before it the old curve, from it the new, sample for sample', async () => {
    const swapped = await play(smooth, 'project', [{ frame: 5000, kind: 'curve', node: 'c', curve: stairs }]);
    const [before, after] = [await play(smooth, 'project'), await play(stairs, 'project')];
    expect(swapped.subarray(0, 5000).every((v, i) => v === before[i])).toBe(true);
    expect(swapped.subarray(5000).every((v, i) => v === after[5000 + i])).toBe(true);
  });

  test('with a fade the new curve takes over linearly, then plays alone', async () => {
    const fade = 0.002, n = Math.round(fade * SR);
    const swapped = await play(smooth, 'project', [{ frame: 5000, kind: 'curve', node: 'c', curve: stairs, fade }]);
    const [before, after] = [await play(smooth, 'project'), await play(stairs, 'project')];
    for (let k = 0; k < n; k++) {
      const share = (k + 1) / (n + 1);
      expect(Math.abs(swapped[5000 + k]! - (share * after[5000 + k]! + (1 - share) * before[5000 + k]!))).toBeLessThan(1e-6);
    }
    expect(swapped.subarray(5000 + n).every((v, i) => v === after[5000 + n + i])).toBe(true);
  });

  test('a free curve keeps its phase through an edit', async () => {
    const swapped = await play(smooth, 'free', [{ frame: 5000, kind: 'curve', node: 'c', curve: stairs }]);
    const after = await play(stairs, 'free');
    expect(swapped.subarray(5000).every((v, i) => v === after[5000 + i])).toBe(true);
  });

  test('an edit needs a curve node and a valid curve; a batch holding a broken one is refused', async () => {
    const rack = await PreparedRack.prepare({ nodes: [{ id: 'c', kind: 'curve', curve: smooth }, { id: 'g', kind: 'gain' }], audio: [] }, { sampleRate: SR, processors });
    expect(() => rack.enqueue([{ frame: 0, kind: 'curve', node: 'g', curve: smooth }])).toThrow('not a curve node');
    const broken = { ...smooth, points: [{ id: 'a', x: 0.5, y: 0, segment: 'line' as const }, { id: 'b', x: 0.2, y: 1, segment: 'line' as const }] };
    expect(() => rack.enqueue([{ frame: 10, kind: 'curve', node: 'c', curve: stairs }, { frame: 20, kind: 'curve', node: 'c', curve: broken }])).toThrow();
  });
});

describe('rack: block splits (plan 01 A9)', () => {
  test('any split from 1 to 256 frames renders the same samples, with a cable on an engine parameter, a synced one, events and a reset', async () => {
    const doc: RackDoc = {
      tempo: [{ beat: 0, bpm: 120 }, { beat: 2, bpm: 140, slope: 10 }],
      nodes: [
        { id: 'lfo', kind: 'processor', processor: 'modulators/synth_lfo', params: { sync: 0, frequency: 3 } },
        { id: 'osc', kind: 'processor', processor: 'producers/sine', params: { note: 57, level: -6 } },
        { id: 'd', kind: 'processor', processor: 'effects/delay_line', sync: { time: { beats: 0.25 } } },
        { id: 'keys', kind: 'midi' }, { id: 'g', kind: 'gain', gain: 0.2 },
      ],
      audio: [{ from: 'osc', to: 'd' }, { from: 'd', to: 'g' }, { from: 'osc', to: 'g' }, { from: 'g', to: 'output' }],
      mod: [{ from: 'lfo', to: 'osc', param: 'note', amount: 0.1 }, { from: 'keys', to: 'g', param: 'gain', amount: 0.8, range: { min: 0, max: 1, scale: { kind: 'linear' } } }],
    };
    const processors = { 'modulators/synth_lfo': synthLfo, 'producers/sine': sine, 'effects/delay_line': delayLine };
    const events = [{ frame: 0, kind: 'play' }, { frame: 700, kind: 'midi', node: 'keys', data: [0x90, 60, 100] }, { frame: 9001, kind: 'base', node: 'osc', param: 'level', value: -12 },
      { frame: 15000, kind: 'reset', node: 'lfo' }, { frame: 20000, kind: 'seek', beat: 1 }, { frame: 26000, kind: 'midi', node: 'keys', data: [0x80, 60, 0] }] as const;
    const render = async (next: () => number) => {
      const rack = await PreparedRack.prepare(doc, { sampleRate: SR, processors, maxBlockFrames: 256 });
      rack.enqueue(events as never);
      const n = 36000, out = new Float32Array(n), blk = [new Float32Array(256), new Float32Array(256)], none = [new Float32Array(256), new Float32Array(256)];
      for (let at = 0; at < n;) {
        const f = Math.min(n - at, next());
        rack.processInto(none, blk, f);
        out.set(blk[0]!.subarray(0, f), at);
        at += f;
      }
      return out;
    };
    let seed = 11;
    const fixed = await render(() => 256), random = await render(() => 1 + ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % 256));
    expect(random.every((v, i) => Object.is(v, fixed[i]))).toBe(true);
  });
});

describe('rack: gain glides (plan 01 A7)', () => {
  const level = (glide?: number) => renderRack({ nodes: [{ id: 'g', kind: 'gain', gain: 0.2, ...(glide === undefined ? {} : { glide }) }], audio: [{ from: 'input', to: 'g' }, { from: 'g', to: 'output' }] },
    { sampleRate: SR, processors, input: [new Float32Array(3000).fill(1), new Float32Array(3000).fill(1)], events: [{ frame: 1000, kind: 'base', node: 'g', param: 'gain', value: 1 }] }).then(([l]) => l!);
  test('a base event glides along a smoothstep over 5 ms by default and ends exactly on its value', async () => {
    const x = await level(), n = 0.005 * SR;
    expect(x[999]).toBe(Math.fround(0.2));
    for (let k = 0; k < n; k++) {
      const u = (k + 1) / n;
      expect(Math.abs(x[1000 + k]! - (0.2 + 0.8 * u * u * (3 - 2 * u)))).toBeLessThan(1e-6);
    }
    expect(x.subarray(1000 + n - 1).every((v) => v === 1)).toBe(true);
  });

  test('the glide does not click on a 220 Hz tone where a step does (tests/click.ts measure: below 3)', async () => {
    const SINE = Float32Array.from({ length: 48000 }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 220 * i) / SR)), J = 24055;
    const score = async (glide?: number) => {
      const [y] = await renderRack({ nodes: [{ id: 'g', kind: 'gain', gain: 0.2, ...(glide === undefined ? {} : { glide }) }], audio: [{ from: 'input', to: 'g' }, { from: 'g', to: 'output' }] },
        { sampleRate: SR, processors, input: [SINE, SINE], events: [{ frame: J, kind: 'base', node: 'g', param: 'gain', value: 1 }] });
      const d2 = (n: number) => Math.abs(y![n]! - 2 * y![n - 1]! + y![n - 2]!);
      let steady = 0, jump = 0;
      for (const [a, b] of [[20000, 24000], [36000, 40000]] as const) for (let n = a; n < b; n++) steady = Math.max(steady, d2(n));
      for (let n = J; n < J + 0.005 * SR + 64; n++) jump = Math.max(jump, d2(n));
      return jump / steady;
    };
    expect(await score()).toBeLessThan(3);
    expect(await score(0)).toBeGreaterThan(100);
  });
  test('glide 0 steps on the event\'s frame', async () => {
    const x = await level(0);
    expect([x[999], x[1000]]).toEqual([Math.fround(0.2), 1]);
  });
});

describe('rack: bypass crossfade (plan 01 A3)', () => {
  test('switching a processor off does not click (tests/click.ts measure: below 3)', async () => {
    const x = Float32Array.from({ length: 48000 }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 220 * i) / SR)), J = 24055;
    // the processed tone is 440 Hz, the dry one 220 Hz: the crossfade between them is all the output does
    const [y] = await renderRack({ nodes: [{ id: 'f', kind: 'processor', processor: 'effects/frequency_shifter', params: { shift: 220 } }], audio: [{ from: 'input', to: 'f' }, { from: 'f', to: 'output' }] },
      { sampleRate: SR, processors: { 'effects/frequency_shifter': frequencyShifter }, input: [x, x], events: [{ frame: J, kind: 'bypass', node: 'f', on: true }] });
    const d2 = (n: number) => Math.abs(y![n]! - 2 * y![n - 1]! + y![n - 2]!);
    let steady = 0, jump = 0;
    for (const [a, b] of [[20000, 24000], [36000, 40000]] as const) for (let n = a; n < b; n++) steady = Math.max(steady, d2(n));
    for (let n = J; n < J + 240 + 64; n++) jump = Math.max(jump, d2(n));
    expect(jump / steady).toBeLessThan(3);
    expect(y!.subarray(J + 240).every((v, i) => v === x[J + 240 + i])).toBe(true); // then the input, bit for bit
  });
});
