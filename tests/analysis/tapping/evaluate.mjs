// The tap detector's evaluation, run against any implementation of the API: the original (defuss-drum-machine, for the
// reference recording) or this port (for the tests and scripts/tapping-eval.mjs). Derived from defuss-drum-machine's
// tests/tapping/evaluate.mjs and baseline.mjs (AGPL-3.0-only there, relicensed by its author to GPL-3.0-or-later for
// this port), with the cases of its tests/tapping.test.mjs that run the detector added. The flow, seeds and arithmetic
// are the original's; besides the original's result tables, every tap list and profile is recorded under a case name.
import { add, backdrop, calibration, cut, grain, marks, match, rate, rng, scaleRms, scene, wav } from './scenes.mjs';

/** The original's quantile: linear interpolation between order statistics. */
export function quantile(values, q) {
  if (!values.length) throw new RangeError('Empty sample');
  const sorted = [...values].sort((a, b) => a - b);
  const k = q * (sorted.length - 1), i = Math.floor(k);
  return sorted[i] + (k - i) * (sorted[Math.min(i + 1, sorted.length - 1)] - sorted[i]);
}
const toDb = (power) => 10 * Math.log10(Math.max(1e-14, power));
const toPower = (db) => 10 ** (db / 10);

/** A tap as the recording keeps it: frame, reportedFrame, velocity, snrDb, similarity (null untrained), lowHighDb. */
export const tapRow = (t) => [t.frame, t.reportedFrame, t.velocity, t.snrDb, t.similarity, t.lowHighDb];

/** The original's low-band peak picker (baseline.mjs), over `impl.spectrum(rate)`'s band powers. */
export async function lowBand(impl, pcm, room) {
  const f = await impl.spectrum(room.sampleRate), series = [], times = [];
  const floor = room.floorDb.map(toPower);
  f.push(pcm, (end, v) => {
    const factor = (from, to) => {
      let p = 0, n = 0;
      for (let i = from; i < to; i++) {
        p += v[i];
        n += floor[i];
      }
      return toDb(Math.max(1, p / Math.max(n, 1e-14)));
    };
    const low = factor(0, 3), high = factor(3, 7);
    const slices = [0, 1, 2].map((b) => Math.max(0, toDb(v[b]) - room.floorDb[b]));
    series.push(0.5 * low + 0.5 * quantile(slices, 0.5) - 0.28 * Math.max(0, high - low));
    times.push((end - f.size / 2) / f.rate);
  });
  const hits = [];
  for (let i = 3; i < series.length - 3; i++) {
    if (series[i] < 10 || series[i] < Math.max(...series.slice(i - 3, i + 4)) || series[i] - Math.min(...series.slice(Math.max(0, i - 24), i)) < 5) continue;
    if (hits.length && times[i] - hits.at(-1).time < 0.055) {
      if (series[i] > hits.at(-1).v) hits[hits.length - 1] = { time: times[i], v: series[i] };
    } else hits.push({ time: times[i], v: series[i] });
  }
  return hits;
}

/** The positive kurtosis-change detector of Hanna and Robine (ICASSP 2009), as the original's baseline.mjs implements
 * it: 512 samples at 8 kHz, 64-sample hops, derivative threshold 4.5, 64 ms exclusion. Independent of the tap API. */
export function kurtosisTaps(pcm, sampleRate) {
  if (sampleRate !== 24000) throw new Error('The benchmark resampler expects 24 kHz');
  const fir = [], radius = 36, cutoff = 3600 / sampleRate;
  for (let k = -radius; k <= radius; k++) {
    const sinc = k === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * k) / (Math.PI * k);
    fir.push(sinc * (0.5 + 0.5 * Math.cos((Math.PI * k) / radius)));
  }
  const norm = fir.reduce((a, b) => a + b, 0), x = new Float64Array(Math.floor(pcm.length / 3));
  for (let i = 0; i < x.length; i++) {
    let s = 0;
    for (let j = Math.max(0, radius - 3 * i); j < Math.min(fir.length, pcm.length - 3 * i + radius); j++) s += fir[j] * pcm[3 * i + j - radius];
    x[i] = s / norm;
  }
  const n = 512, hop = 64, hits = [];
  let previous;
  for (let stop = n; stop <= x.length; stop += hop) {
    let mean = 0, v = 0, m4 = 0;
    for (let i = stop - n; i < stop; i++) mean += x[i];
    mean /= n;
    for (let i = stop - n; i < stop; i++) {
      const sq = (x[i] - mean) ** 2;
      v += sq;
      m4 += sq * sq;
    }
    const k = v > 1e-14 ? (n * m4) / (v * v) : 3, d = previous === undefined ? 0 : k - previous;
    previous = k;
    if (d <= 4.5) continue;
    const time = stop / 8000;
    if (hits.length && time - hits.at(-1).time < 0.064) {
      if (d > hits.at(-1).v) hits[hits.length - 1] = { time, v: d };
    } else hits.push({ time, v: d });
  }
  return hits;
}

/** The 16 composite takes of the evaluation, per strike set (two recordings, original and high-passed at 880 Hz):
 * four count-in taps and three bars of a syncopated pattern at 74, 103, 127 and 162 BPM, from the original's seeds.
 * `ambient` is the room tone at its evaluation level, scaleRms(wav('709869'), 0.0026). */
export function compositeTakes(ambient) {
  return ['563819', '180623'].flatMap((id) => {
    const raw = wav(id);
    return [false, true].map((bright) => {
      const label = id + (bright ? '-highpass' : '-original'), grains = marks[id].slice(0, 7).map((t) => grain(raw, t, bright));
      const takes = [74, 103, 127, 162].map((bpm, j) => scene(ambient, grains.slice(3), bpm, 1001 + 719 * j + Number(id) + (bright ? 37 : 0)));
      return { id, bright, label, grains, takes };
    });
  });
}

/**
 * Runs the original's evaluation and the detector cases of its unit tests with `impl`:
 * { measureRoom, learnTaps, learnDistractors, detectTaps, refineCountIn, quantizeKicks, estimatePulse, groupTaps,
 *   spectrum(rate) -> { size, rate, push(pcm, each(end, features)) } }.
 * Returns the original's result tables (`results`), every tap list (`cases`: name -> { profile, taps: tapRow[] }),
 * every profile (`profiles`) and the calibration errors it expects (`errors`).
 */
export async function evaluate(impl) {
  const cases = {}, profiles = {}, errors = {};
  let cpuMs = 0, seconds = 0;
  const detect = async (name, pcm, profileName) => {
    const taps = await impl.detectTaps(pcm, profiles[profileName]);
    cases[name] = { profile: profileName, taps: taps.map(tapRow) };
    return taps;
  };
  const keep = (name, profile) => (profiles[name] = profile);

  const ambient = scaleRms(wav('709869'), 0.0026), keyboard = wav('215744');
  const quiet = keep('quiet', await impl.measureRoom(cut(ambient, 0, 2.4), rate));
  const models = ['lowBand', 'kurtosis', 'roomOnly', 'calibrated'];
  const totals = Object.fromEntries(models.map((m) => [m, { tp: 0, fp: 0, fn: 0, errors: [], lags: [] }]));
  const transcriptions = [], groups = {}, negatives = [], nuisanceTests = [], holdoutTakes = [];
  for (const { id, bright, label, grains, takes } of compositeTakes(ambient)) {
    const trained = keep(`${label}/trained`, await impl.learnTaps(quiet, calibration(ambient, grains.slice(0, 3))));
    groups[label] = Object.fromEntries(models.map((m) => [m, { tp: 0, fp: 0, fn: 0 }]));
    for (const data of takes) {
      const { bpm } = data;
      const out = {
        lowBand: await lowBand(impl, data.pcm, quiet),
        kurtosis: kurtosisTaps(data.pcm, rate),
        roomOnly: await detect(`${label}/${bpm}/roomOnly`, data.pcm, 'quiet'),
      };
      const start = performance.now();
      out.calibrated = await detect(`${label}/${bpm}/calibrated`, data.pcm, `${label}/trained`);
      cpuMs += performance.now() - start;
      seconds += data.pcm.length / rate;
      for (const m of models) {
        const r = match(data.times, out[m].map((t) => t.time));
        const g = groups[label][m], a = totals[m];
        for (const k of ['tp', 'fp', 'fn']) {
          a[k] += r[k];
          g[k] += r[k];
        }
        for (const [i, j] of r.mapped) {
          const hit = out[m][j];
          a.errors.push(1000 * Math.abs(hit.time - data.times[i]));
          if (hit.reportedFrame !== undefined) a.lags.push(((hit.reportedFrame - hit.frame) * 1000) / rate);
        }
      }
      const taps = out.calibrated, count = taps.slice(0, 4).map((t) => t.time), kick = taps.slice(4), clock = impl.refineCountIn(count, kick);
      const free = impl.estimatePulse(kick.map((x) => x.time));
      const row = {
        label, bpm, freeState: free.state, freeBpm: free.candidates[0]?.bpm ?? null, freeCandidates: free.candidates.map((c) => +c.bpm.toFixed(2)),
        hits: taps.length, expected: data.times.length, estimate: clock?.bpm ?? null, correctSteps: 0, expectedSteps: data.steps.length - 4,
      };
      if (clock) {
        const kicks = impl.quantizeKicks(kick, clock);
        const assoc = match(data.times.slice(4), kick.map((t) => t.time));
        for (const [i, j] of assoc.mapped) if (kicks[j].step === data.steps[i + 4]) row.correctSteps++;
      }
      transcriptions.push(row);
    }
    const typing = backdrop(ambient, 4, keyboard.length / rate);
    add(typing, scaleRms(keyboard, 0.019), 0, 1);
    // Learn eight unwanted examples from the first 4 s. Evaluate separate keyboard audio from 5 s onward.
    const trainingKeys = Array.from({ length: 8 }, (_, i) => cut(typing, i * 0.5, (i + 1) * 0.5));
    let rejected = `${label}/trained`, overlap = false;
    try {
      keep(`${label}/distractors`, await impl.learnDistractors(trained, trainingKeys));
      rejected = `${label}/distractors`;
    } catch (error) {
      if (!String(error).includes('overlap')) throw error;
      errors[`${label}/distractors`] = String(error.message);
      overlap = true;
    }
    const unseenKeys = cut(typing, 5, typing.length / rate);
    const before = (await detect(`${label}/keys/trained`, unseenKeys, `${label}/trained`)).length,
      after = (await detect(`${label}/keys/rejecting`, unseenKeys, rejected)).length;
    const held = scene(ambient, grains.slice(3), bright ? 138 : 88, 25879 + Number(id) + (bright ? 11 : 0), [2, 4, 7, 10, 12, 15], 2);
    const holdResult = async (name, profile) => {
      const hs = await detect(name, held.pcm, profile), m = match(held.times, hs.map((x) => x.time));
      const perf = hs.slice(4), clock = impl.refineCountIn(hs.slice(0, 4).map((x) => x.time), perf);
      const scored = clock ? impl.quantizeKicks(perf, clock) : [];
      const mapped = match(held.times.slice(4), perf.map((t) => t.time)).mapped;
      return {
        tp: m.tp, fp: m.fp, fn: m.fn, estimatedBpm: clock?.bpm ?? null,
        correctSteps: mapped.filter(([i, j]) => scored[j]?.step === held.steps[i + 4]).length, expectedSteps: held.steps.length - 4,
      };
    };
    const hBefore = await holdResult(`${label}/held/trained`, `${label}/trained`), hAfter = await holdResult(`${label}/held/rejecting`, rejected);
    nuisanceTests.push({ label, overlap, seconds: unseenKeys.length / rate, before, after });
    holdoutTakes.push({ label, bpm: held.bpm, positiveProfile: hBefore, withDistractors: hAfter });
    const hum = backdrop(ambient, 7, 10);
    for (let i = 0; i < hum.length; i++) {
      const t = i / rate;
      hum[i] += 0.02 * Math.min(1, t / 1.5) * Math.sin(2 * Math.PI * 50 * t);
    }
    for (const [source, pcm] of [['room', cut(ambient, 3, 40)], ['keyboard', typing], ['hum', hum]]) {
      const counts = {};
      for (const m of models)
        counts[m] = (m === 'lowBand' ? await lowBand(impl, pcm, quiet)
          : m === 'kurtosis' ? kurtosisTaps(pcm, rate)
          : await detect(`${label}/${source}/${m}`, pcm, m === 'calibrated' ? `${label}/trained` : 'quiet')).length;
      negatives.push({ label, source, seconds: pcm.length / rate, ...counts });
    }
  }
  const raw = wav('563819'), annotations = marks['563819'];
  const noise = keep('563819-suffix/room', await impl.measureRoom(cut(raw, 0.35, 1.56), rate));
  keep('563819-suffix/trained', await impl.learnTaps(noise, annotations.slice(0, 3).map((t) => cut(raw, t - 0.2, t + 0.25))));
  const suffix = 4.2, rest = cut(raw, suffix, raw.length / rate), expected = annotations.slice(3).map((t) => t - suffix);
  const heldout = { expected: expected.length };
  for (const m of models) {
    const r = match(expected, (m === 'lowBand' ? await lowBand(impl, rest, noise)
      : m === 'kurtosis' ? kurtosisTaps(rest, rate)
      : await detect(`563819-suffix/${m}`, rest, m === 'calibrated' ? '563819-suffix/trained' : '563819-suffix/room')).map((t) => t.time));
    heldout[m] = { tp: r.tp, fp: r.fp, fn: r.fn };
  }
  const natural = {};
  for (const id of ['440172', '678902']) {
    const x = wav(id), isolated = id === '440172';
    const intervals = isolated ? [[0.13, 0.81], [1.25, 2.09]] : [[0.65, 1.28], [1.8, 2.5], [2.92, 3.76]];
    const noisePCM = Float32Array.from(intervals.flatMap(([a, b]) => Array.from(cut(x, a, b))));
    const floor = keep(`${id}/room`, await impl.measureRoom(noisePCM, rate)), examples = isolated
      ? marks[id].slice(0, 3).map((t) => cut(x, t - 0.18, t + 0.25))
      : marks['678902_groups'].slice(0, 3).map(([a, b]) => cut(x, a - 0.08, b + 0.1));
    const learned = keep(`${id}/trained`, await impl.learnTaps(floor, examples)), from = isolated ? 4.1 : 4.7, pcm = cut(x, from, x.length / rate);
    natural[id] = {};
    if (!isolated && learned.roll) {
      const contacts = await impl.detectTaps(pcm, learned), hits = impl.groupTaps(contacts, learned.roll).map((t) => t.time + from), gs = marks['678902_groups'].slice(3);
      natural[id].grouped = { model: learned.roll, perGesture: gs.map(([a, b]) => hits.filter((t) => t >= a && t <= b).length), total: hits.length };
    }
    for (const m of models) {
      const events = (m === 'lowBand' ? await lowBand(impl, pcm, floor)
        : m === 'kurtosis' ? kurtosisTaps(pcm, rate)
        : await detect(`${id}/${m}`, pcm, m === 'calibrated' ? `${id}/trained` : `${id}/room`)).map((t) => t.time + from);
      if (isolated) {
        const r = match(marks[id].slice(3), events);
        natural[id][m] = { tp: r.tp, fp: r.fp, fn: r.fn };
      } else {
        const windows = marks['678902_groups'].slice(3), emitted = windows.map(([a, b]) => events.filter((t) => t >= a && t <= b).length);
        natural[id][m] = { perGesture: emitted, extrasOutside: events.length - emitted.reduce((a, b) => a + b, 0) };
      }
    }
  }
  for (const a of Object.values(totals)) {
    a.f1 = +((2 * a.tp) / (2 * a.tp + a.fp + a.fn)).toFixed(4);
    a.medianAbsMs = +quantile(a.errors, 0.5).toFixed(2);
    a.p95AbsMs = +quantile(a.errors, 0.95).toFixed(2);
    if (a.lags.length) a.p95DecisionMs = +quantile(a.lags, 0.95).toFixed(1);
    delete a.errors;
    delete a.lags;
  }
  const fits = transcriptions.filter((s) => s.estimate !== null);
  const tempo = {
    accepted: fits.length,
    maxBpmError: fits.length ? Math.max(...fits.map((x) => Math.abs(x.estimate - x.bpm))) : null,
    correctSteps: transcriptions.reduce((s, x) => s + x.correctSteps, 0),
    expectedSteps: transcriptions.reduce((s, x) => s + x.expectedSteps, 0),
  };

  // Cases of the original's unit tests (tests/tapping.test.mjs) that run the detector.
  const waves = marks['563819'].map((t) => grain(raw, t));
  const split = scene(ambient, waves.slice(3), 113, 903, [0, 3, 6, 9, 12, 15], 2);
  await detect('split/113', split.pcm, '563819-original/trained');
  await detect('split/113/tail', split.pcm.subarray(0, Math.round((split.times.at(-1) + 0.018) * rate)), '563819-original/trained');
  await detect('quiet/fan', cut(ambient, 3, 10), '563819-original/trained');
  for (const fs of [16000, 24000, 44100, 48000, 96000]) {
    const rand = rng(8835), noiseFs = Float32Array.from({ length: Math.ceil(fs * 1.3) }, () => 0.001 * (rand() - 0.5));
    keep(`rates/${fs}/room`, await impl.measureRoom(noiseFs, fs));
    const sample = (t, amp = 0.16) => (t < 0 || t > 0.18 ? 0 : amp * (Math.sin(2 * Math.PI * 114 * t) + 0.18 * Math.sin(2 * Math.PI * 985 * t)) * Math.exp(-t * 47));
    const clip = (offset) => Float32Array.from({ length: Math.round(fs * 0.45) }, (_, i) => noiseFs[i] + sample(i / fs - 0.12, offset));
    keep(`rates/${fs}/trained`, await impl.learnTaps(profiles[`rates/${fs}/room`], [0.06, 0.12, 0.19, 0.25].map(clip)));
    const x = Float32Array.from({ length: Math.ceil(fs * 1.4) }, (_, i) => noiseFs[i % noiseFs.length] + [0.2, 0.69, 1.08].reduce((a, t) => a + sample(i / fs - t), 0));
    await detect(`rates/${fs}`, x, `rates/${fs}/trained`);
  }
  const keys = scaleRms(keyboard, 0.019);
  keep('keys/distractors', await impl.learnDistractors(profiles['563819-original/trained'], Array.from({ length: 8 }, (_, i) => cut(keys, i * 0.5, (i + 1) * 0.5))));
  try {
    await impl.learnDistractors(profiles['563819-original/trained'], calibration(ambient, waves.slice(0, 3)));
  } catch (error) {
    errors['taps-as-distractors'] = String(error.message);
  }

  return {
    results: {
      scenes: transcriptions.length, totals, groups, transcriptions, natural, holdoutTakes, nuisanceTests,
      tempo, heldout, negatives,
    },
    performance: { analysedSeconds: seconds, wallMs: cpuMs, speed: (seconds * 1000) / cpuMs },
    cases, profiles, errors,
  };
}
