/** The musical clock (plans/01-existing-processors-20261210-bfd26955.md A2, "Transport" and "Release checks"). The
 * references are computed independently: tempo integrated numerically in double, grid frames from seconds times rate. */
import { describe, expect, test } from 'bun:test';
import { MeterMap, MusicalClock, TempoMap, type Span } from '../src/clock.ts';

const SR = 48000;

/** Seconds to reach `beat` under `bpm(t)` (BPM as a function of elapsed seconds), by small Euler steps. */
function integrate(bpm: (t: number) => number, beat: number, dt = 1e-6): number {
  let t = 0, b = 0;
  while (b < beat) {
    const step = Math.min(dt, ((beat - b) * 60) / bpm(t));
    b += (bpm(t + step / 2) * step) / 60;
    t += step;
  }
  return t;
}

const gridOf = (spans: readonly Span[], clock: MusicalClock, division: number) =>
  spans.flatMap((s) => clock.grid(s, division));

describe('TempoMap', () => {
  test('a constant tempo maps beats to seconds as 60 / bpm, both ways', () => {
    const map = new TempoMap([{ beat: 0, bpm: 123.45 }]);
    expect(map.secondsAt(1)).toBeCloseTo(60 / 123.45, 14);
    expect(map.beatAt(map.secondsAt(37.25))).toBeCloseTo(37.25, 12);
    expect(map.bpmAt(1000)).toBe(123.45);
  });

  test('a ramp linear in elapsed seconds follows the analytic integral, and inverts', () => {
    // 120 BPM rising 2.5 BPM per second for 8 beats, then 140 held
    const map = new TempoMap([{ beat: 0, bpm: 120, slope: 2.5 }, { beat: 8, bpm: 140 }]);
    for (const beat of [0.5, 2, 7.999]) {
      const reference = integrate((t) => 120 + 2.5 * t, beat);
      expect(Math.abs(map.secondsAt(beat) - reference)).toBeLessThan(1e-6);
      expect(map.beatAt(map.secondsAt(beat))).toBeCloseTo(beat, 10);
    }
    const end = map.secondsAt(8);
    expect(map.secondsAt(12) - end).toBeCloseTo((4 * 60) / 140, 12);
    expect(map.bpmAt(4)).toBeCloseTo(120 + 2.5 * map.secondsAt(4), 10);
  });

  test('rejects maps it cannot play', () => {
    expect(() => new TempoMap([])).toThrow(RangeError);
    expect(() => new TempoMap([{ beat: 1, bpm: 120 }])).toThrow(RangeError);
    expect(() => new TempoMap([{ beat: 0, bpm: 120 }, { beat: 0, bpm: 90 }])).toThrow(RangeError);
    expect(() => new TempoMap([{ beat: 0, bpm: 0 }])).toThrow(RangeError);
    // a falling ramp that would stop before its segment ends, and a last segment that falls forever
    expect(() => new TempoMap([{ beat: 0, bpm: 60, slope: -60 }, { beat: 8, bpm: 60 }])).toThrow(RangeError);
    expect(() => new TempoMap([{ beat: 0, bpm: 120, slope: -1 }])).toThrow(RangeError);
  });
});

describe('MeterMap', () => {
  test('bars follow numerator and denominator: a 7/8 bar spans 3.5 quarter notes', () => {
    const meter = new MeterMap([{ bar: 0, numerator: 4, denominator: 4 }, { bar: 2, numerator: 7, denominator: 8 }]);
    expect(meter.beatOfBar(2)).toBe(8);
    expect(meter.beatOfBar(3)).toBe(11.5);
    expect(meter.barAt(12)).toEqual({ bar: 3, beat: 0.5, length: 3.5 });
    expect(meter.barAt(7.75)).toEqual({ bar: 1, beat: 3.75, length: 4 });
  });
});

describe('MusicalClock', () => {
  test('ten minutes at 123.45 BPM: every sixteenth within half a frame of the analytic grid, none missed', () => {
    const clock = new MusicalClock(SR, new TempoMap([{ beat: 0, bpm: 123.45 }]));
    clock.schedule({ frame: 0, kind: 'play' });
    const frames = 600 * SR, grid: number[] = [];
    for (let at = 0; at < frames; at += 128) for (const g of gridOf(clock.advance(Math.min(128, frames - at)), clock, 0.25)) grid.push(g.frame);
    const step = (SR * 60) / 123.45 / 4;
    expect(grid.length).toBe(Math.floor((frames - 0.5) / step) + 1);
    let worst = 0;
    grid.forEach((f, k) => (worst = Math.max(worst, Math.abs(f - k * step))));
    expect(worst).toBeLessThanOrEqual(0.5 + 1e-6);
  });

  test('grid frames do not depend on how the stream is split', () => {
    const map = new TempoMap([{ beat: 0, bpm: 100, slope: 3 }, { beat: 16, bpm: 140 }]);
    const run = (sizes: () => number) => {
      const clock = new MusicalClock(SR, map);
      clock.schedule({ frame: 0, kind: 'play' });
      clock.schedule({ frame: 0, kind: 'loop', loop: { start: 2, end: 10 } });
      const out: string[] = [];
      for (let at = 0; at < 20 * SR; ) {
        const n = Math.min(sizes(), 20 * SR - at);
        for (const g of gridOf(clock.advance(n), clock, 0.5)) out.push(`${g.frame}:${g.beat}:${g.epoch}`);
        at += n;
      }
      return out;
    };
    let seed = 7;
    const random = () => 1 + ((seed = (seed * 1103515245 + 12345) % 2 ** 31) % 777);
    expect(run(random)).toEqual(run(() => 4096));
  });

  test('a loop across a tempo ramp repeats every pass on the same frames, each pass a new epoch', () => {
    const map = new TempoMap([{ beat: 0, bpm: 120 }, { beat: 4, bpm: 120, slope: 4 }, { beat: 12, bpm: 140 }]);
    const clock = new MusicalClock(SR, map);
    clock.schedule({ frame: 0, kind: 'play' });
    clock.schedule({ frame: 0, kind: 'loop', loop: { start: 2, end: 10 } });
    const beats = gridOf(clock.advance(30 * SR), clock, 1);
    const passLength = Math.round((map.secondsAt(10) - map.secondsAt(2)) * SR);
    const pass = (epoch: number) => beats.filter((g) => g.epoch === epoch);
    const relative = (epoch: number) => pass(epoch).map((g) => g.frame - pass(epoch)[0]!.frame);
    expect(pass(1).map((g) => g.beat)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(pass(2).map((g) => g.beat)).toEqual([2, 3, 4, 5, 6, 7, 8, 9]);
    expect(relative(2)).toEqual([2, 3, 4, 5, 6, 7, 8, 9].map((b) => Math.round((map.secondsAt(b) - map.secondsAt(2)) * SR)));
    expect(relative(3)).toEqual(relative(2));
    // the second pass starts where the first reached beat 10, and each pass is equally long
    expect(pass(2)[0]!.frame).toBe(Math.round(map.secondsAt(10) * SR));
    expect(pass(3)[0]!.frame).toBe(pass(2)[0]!.frame + passLength);
    for (const g of pass(1)) expect(Math.abs(g.frame - map.secondsAt(g.beat) * SR)).toBeLessThanOrEqual(0.5);
  });

  test('starting in the middle of a bar: the first beat on the grid comes at its own time from the seek', () => {
    const map = new TempoMap([{ beat: 0, bpm: 90 }]);
    const clock = new MusicalClock(SR, map);
    clock.schedule({ frame: 1000, kind: 'seek', beat: 5.5 });
    clock.schedule({ frame: 1000, kind: 'play' });
    const spans = clock.advance(SR);
    expect(spans[0]).toMatchObject({ frame: 0, frames: 1000, playing: false });
    const [first] = gridOf(spans, clock, 1);
    expect(first).toEqual({ frame: 1000 + Math.round(((6 - 5.5) * 60 / 90) * SR), beat: 6, epoch: 1 });
    expect(clock.beatAt(spans.at(-1)!, 1000)).toBe(5.5);
  });

  test('a tempo change keeps the beat where it is and moves later beats', () => {
    const clock = new MusicalClock(SR, new TempoMap([{ beat: 0, bpm: 120 }]));
    clock.schedule({ frame: 0, kind: 'play' });
    clock.schedule({ frame: SR, kind: 'tempo', tempo: new TempoMap([{ beat: 0, bpm: 60 }]) }); // at beat 2
    const spans = clock.advance(3 * SR);
    const grid = gridOf(spans, clock, 1).map((g) => [g.frame, g.beat]);
    expect(grid).toEqual([[0, 0], [SR / 2, 1], [SR, 2], [2 * SR, 3]]);
  });

  test('stopped, the beat holds and no grid point fires; a command in the past applies at once', () => {
    const clock = new MusicalClock(SR, new TempoMap([{ beat: 0, bpm: 120 }]));
    clock.schedule({ frame: 0, kind: 'play' });
    clock.schedule({ frame: SR, kind: 'stop' });
    const spans = clock.advance(2 * SR);
    expect(gridOf(spans, clock, 1).map((g) => g.beat)).toEqual([0, 1]);
    expect(clock.beatAt(spans.at(-1)!, 2 * SR - 1)).toBe(2);
    clock.schedule({ frame: 0, kind: 'play' }); // already past: from the next frame
    const [next] = clock.advance(SR);
    expect(next).toMatchObject({ frame: 2 * SR, playing: true, epoch: 2 });
    expect(() => clock.schedule({ frame: 0, kind: 'seek', beat: -1 })).toThrow(RangeError);
  });
});
