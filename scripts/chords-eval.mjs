// SPDX-License-Identifier: GPL-3.0-or-later
// The chord ranker's evaluation on the lab's four corpora, gesture by gesture against the lab's recorded results,
// and the port's speed, in whatever runtime runs this file (reads src/ directly; needs wasm/: make wasm):
//   node scripts/chords-eval.mjs [--lab=<plans/defuss-chord-ranking>] [--corpora=isolated,cantoria,guitarset,profile]
//        [--engines=spectral,neural] [--resampler=port|fast|high] [--rounds=N] [--out=file.json]
//   bun scripts/chords-eval.mjs ...
// Ports study.py (isolated, cantoria, guitarset, summarize, parse_harte, stable_note) and profile.py's fit from the
// defuss chord-ranking lab, whose notice reads: Copyright (c) 2026 defuss chord-ranking contributors, MIT License.
// It runs them over the lab's data/ (fetched by its fetch.py; read-only here) and compares each row with
// results/*-rankings.jsonl (every field: rank, top five, support, bass) and each total with results/*.json, for the
// spectral engines and for Basic Pitch (`neural`: src/analysis/basic_pitch.ts, isolated and Cantoria only, since the
// lab leaves GuitarSet out of it: Basic Pitch was trained on GuitarSet). Floats of
// the profile rows (mass5, labelled_probability, temperature, mean_top5_mass) are compared within a tolerance,
// reported as the largest difference. The GuitarSet zips are read with `unzip -p`.
// --resampler: `port` (the default) is this module's resample_poly; `fast` and `high` convert with
// utilities/resampler instead, the alternative the plan's Rate contract measures.
// Speed (--rounds, default 3, 0 skips): per gesture of the isolated corpus, rankAudio from the 22,050 Hz signal
// (trim, five slices, all three engines, decoding) and from the file's PCM (plus the conversion); median and p95 ms
// after one untimed round. `uv run scripts/chords-reference.py bench` times the lab on the same gestures.
// VERIFIED: runs on 2026-12-05 (Node 26.13.1 and Bun 1.4.3, load average 5 to 13) found every row equal: 1,764 of
// 1,764 isolated (147 gestures), 443 of 443 Cantoria (58 windows, 269 exclusions), 25,920 of 25,920 GuitarSet
// (2,160 events), 144 of 144 profile rows; all totals equal; the fitted temperature within 6.4e-10 relative, mass5
// within 1.3e-8, labelled probabilities within 3.5e-8 and the fitted templates within 1.3e-8 of the lab's.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const option = (name, fallback) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const lab = resolve(option('lab', join(root, 'plans/defuss-chord-ranking')));
const corpora = option('corpora', 'isolated,cantoria,guitarset,profile').split(',').filter(Boolean);
const engines = option('engines', 'spectral,neural').split(',').filter(Boolean);
const resampler = option('resampler', 'port');
const rounds = Number(option('rounds', 3));
const out = option('out', undefined);
const runtime = typeof Bun !== 'undefined' ? `bun ${Bun.version}` : `node ${process.version}`;
const log = (msg, kv = {}) => console.log(`${new Date().toISOString()} INFO ${msg}`, ...Object.entries(kv).map(([k, v]) => `${k}=${v}`));
// make bench runs this on every machine; without the gitignored lab folder there is nothing to compare.
if (!existsSync(join(lab, 'data')) || !existsSync(join(lab, 'results'))) {
  console.log(`${new Date().toISOString()} WARN no lab data or results, nothing evaluated lab=${lab}`);
  process.exit(0);
}
if (!['port', 'fast', 'high'].includes(resampler)) throw new Error('--resampler is port, fast or high');

const c = await import(pathToFileURL(join(root, 'src/analysis/chords.ts')).href);
const model = await (await import(pathToFileURL(join(root, 'src/analysis/basic_pitch.ts')).href)).basicPitch.create();
/** chords.py neural over analyze's slices of a gesture at 22,050 Hz, pooled like the lab. */
async function neuralEvidence(gesture, pooled) {
  const slices = await c.gestureSlices(gesture, { pooled });
  return c.foldActivations(slices.map((s) => ({ activation: model.sliceActivation(gesture.subarray(s.start, s.start + s.length)), rms: s.rms })));
}
const { resample } = await import(pathToFileURL(join(root, 'src/utilities/resampler.ts')).href);
const { NAMES, SLICE, chordName, pitchClass } = c;
const SR = 22050;
const CHORDS = Object.fromEntries(c.QUALITIES.map((q) => [q, c.CHORDS[q]]));
const KEYS = c.QUALITIES.flatMap((q) => NAMES.map((_, r) => [r, q]));
const MASKS = KEYS.map(([r, q]) => new Set(CHORDS[q].map((i) => (r + i) % 12)));
const sameSet = (a, b) => a.size === b.size && [...a].every((x) => b.has(x));
const argmax = (v) => v.reduce((best, x, i) => (x > v[best] ? i : best), 0);
/** Python's round() of a float: halves to even. */
const pyRound = (x) => {
  const f = Math.floor(x), d = x - f;
  return d > 0.5 ? f + 1 : d < 0.5 ? f : f % 2 === 0 ? f : f + 1;
};
const mod = (a, n) => ((a % n) + n) % n;
/** numpy's pairwise sum of float64 values. */
function pairwise(x, from = 0, n = x.length) {
  if (n < 8) {
    let r = 0;
    for (let i = 0; i < n; i++) r += x[from + i];
    return r;
  }
  if (n <= 128) {
    const r = x.slice(from, from + 8);
    let i = 8;
    for (; i < n - (n % 8); i += 8) for (let j = 0; j < 8; j++) r[j] += x[from + i + j];
    let res = ((r[0] + r[1]) + (r[2] + r[3])) + ((r[4] + r[5]) + (r[6] + r[7]));
    for (; i < n; i++) res += x[from + i];
    return res;
  }
  let half = Math.floor(n / 2);
  half -= half % 8;
  return pairwise(x, from, half) + pairwise(x, from + half, n - half);
}

/** scipy.io.wavfile.read and chords.py decode_wave's scaling: PCM8 (x - 128) / 128, PCM16/24/32 by the dtype's minimum
 * (24-bit data left-justified in int32, as scipy reads it), float32 as is, all in float32. */
function readWav(bytes) {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WAVE') throw new Error('not a WAV file');
  let format = 0, channels = 0, rate = 0, bits = 0;
  for (let i = 12; i + 8 <= b.length;) {
    const id = b.toString('ascii', i, i + 4), size = b.readUInt32LE(i + 4), d = i + 8;
    if (id === 'fmt ') {
      [format, channels, rate, bits] = [b.readUInt16LE(d), b.readUInt16LE(d + 2), b.readUInt32LE(d + 4), b.readUInt16LE(d + 14)];
      if (format === 0xfffe) format = b.readUInt16LE(d + 24);
    } else if (id === 'data') {
      const width = bits / 8, frames = Math.floor(Math.min(size, b.length - d) / (width * channels));
      const ch = Array.from({ length: channels }, () => new Float32Array(frames));
      for (let f = 0; f < frames; f++)
        for (let k = 0; k < channels; k++) {
          const at = d + (f * channels + k) * width;
          let v;
          if (format === 3 && bits === 32) v = b.readFloatLE(at);
          else if (bits === 8) v = (b.readUInt8(at) - 128) / 128;
          else if (bits === 16) v = b.readInt16LE(at) / 32768;
          else if (bits === 24) v = Math.fround(b.readIntLE(at, 3) * 256) / 2147483648;
          else if (bits === 32) v = Math.fround(b.readInt32LE(at)) / 2147483648;
          else throw new Error(`unsupported WAV: format ${format}, ${bits} bits`);
          ch[k][f] = v;
        }
      return { sampleRate: rate, channels: ch };
    }
    i = d + size + (size & 1);
  }
  throw new Error('no data chunk');
}

/** The recording at 22,050 Hz: the port's conversion, or utilities/resampler's after the same float32 channel mean. */
async function toSignal(wav) {
  if (resampler === 'port' || wav.sampleRate === SR) return c.toAnalysisRate(wav);
  let pcm = wav.channels[0];
  if (wav.channels.length > 1) {
    pcm = new Float32Array(pcm.length);
    for (let i = 0; i < pcm.length; i++) {
      let s = 0;
      for (const ch of wav.channels) s = Math.fround(s + ch[i]);
      pcm[i] = s / wav.channels.length;
    }
  }
  return (await resample({ sampleRate: wav.sampleRate, channels: [pcm] }, SR, { quality: resampler })).channels[0];
}

async function rankResult(ev, palette, good, bass = null) {
  const ranking = await c.order(ev, palette);
  const at = ranking.findIndex((i) => good.has(i));
  const b = argmax(ev.bass);
  return { rank: at < 0 ? null : at + 1, supported: at >= 0, top5: ranking.slice(0, 5).map(chordName), bass: NAMES[b], bass_match: bass === null ? null : b === bass };
}

/** Python's sorted() of pathlib paths under dir/*: by directory name, then file name. */
function files(dir) {
  const rows = [];
  for (const sub of readdirSync(dir).sort()) {
    if (!statSync(join(dir, sub)).isDirectory()) continue;
    for (const f of readdirSync(join(dir, sub)).sort()) if (statSync(join(dir, sub, f)).isFile()) rows.push([sub, f]);
  }
  return rows.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0)).map(([d, f]) => join(dir, d, f));
}

function isolatedLabel(path) {
  const label = basename(join(path, '..'));
  if (label === 'Noise') return null;
  return (label.endsWith('m') ? 12 : 0) + pitchClass(label.endsWith('m') ? label.slice(0, -1) : label);
}

async function* isolated(data, engine) {
  for (const path of files(join(data, 'isolated'))) {
    const signal = await toSignal(readWav(readFileSync(path)));
    const [start, stop] = await c.clipBounds(signal);
    const gesture = signal.subarray(start, stop), target = isolatedLabel(path);
    for (const timing of ['first', 'pooled']) {
      const pooled = timing === 'pooled';
      const features = engine === 'neural' ? { 'basic-pitch': await neuralEvidence(gesture, pooled) } : await c.analyze(gesture, { pooled });
      for (const method of Object.keys(features))
        for (const palette of [24, 240])
          yield { id: basename(path), reference: target === null ? 'noise' : chordName(target), method, timing, palette,
            ...(await rankResult(features[method], palette, target === null ? new Set() : new Set([target]))) };
    }
  }
}

function nearest(track, times) {
  const t = track.map((r) => r[0]);
  return times.map((time) => {
    let lo = 0, hi = t.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (t[mid] < time) lo = mid + 1;
      else hi = mid;
    }
    const right = Math.min(Math.max(lo, 1), t.length - 1), left = right - 1;
    return track[time - t[left] <= t[right] - time ? left : right];
  });
}

function stableNote(pyin, crepe, times) {
  const p = nearest(pyin, times), q = nearest(crepe, times);
  const good = times.map((_, i) => p[i][1] > 0 && q[i][1] > 0 && p[i][2] >= 0.15 && q[i][2] >= 0.5);
  if (good.filter(Boolean).length < 18) return null;
  const a = [], b = [];
  good.forEach((g, i) => {
    if (!g) return;
    a.push(69 + 12 * Math.log2(p[i][1] / 440));
    b.push(69 + 12 * Math.log2(q[i][1] / 440));
  });
  const agree = a.map((x, i) => Math.abs(x - b[i]) <= 0.45);
  const agreeing = agree.filter(Boolean).length;
  if (agreeing < 18) return null;
  const counts = new Map();
  agree.forEach((ok, i) => {
    if (!ok) return;
    const rounded = pyRound(0.5 * (a[i] + b[i])); // np.rint: halves to even
    counts.set(rounded, (counts.get(rounded) ?? 0) + 1);
  });
  let note = null, count = -1;
  for (const [k, n] of counts) if (n > count) [note, count] = [k, n];
  return count >= Math.max(18, 0.75 * agreeing) ? note : null;
}

const csv = (path) => readFileSync(path, 'utf8').trim().split('\n').map((l) => l.split(',').map(Number));

async function* cantoria(data, engine) {
  const d = join(data, 'cantoria');
  for (const piece of ['HCB', 'RRC', 'VBP']) {
    const signal = await toSignal(readWav(readFileSync(join(d, 'Audio', `Cantoria_${piece}_Mix.wav`))));
    const tracks = [...'SATB'].map((part) => ['pyin', 'crepe'].map((alg) => csv(join(d, `F0_${alg}`, `Cantoria_${piece}_${part}.csv`))));
    const stop = signal.length / SR - 0.3 + 1e-8, count = Math.ceil(stop / 0.5);
    for (let k = 0; k < count; k++) {
      const t = k * 0.5, times = Array.from({ length: 30 }, (_, i) => t + 0.01 * i);
      const notes = tracks.map(([p, q]) => stableNote(p, q, times));
      const row = { id: `${piece}@${t.toFixed(1)}`, source: piece };
      if (notes.includes(null)) {
        yield { ...row, excluded: 'unstable/unvoiced' };
        continue;
      }
      const pcs = new Set(notes.map((n) => mod(n, 12)));
      if (pcs.size < 3) {
        yield { ...row, excluded: 'under three pitch classes' };
        continue;
      }
      const good = new Set(MASKS.flatMap((m, i) => (sameSet(m, pcs) ? [i] : [])));
      const clip = signal.subarray(pyRound(t * SR), pyRound((t + 0.3) * SR));
      // The lab's neural(clip) is one slice, folded without pooling; one pooled slice of weight 1 folds the same.
      const ev = engine === 'neural' ? { 'basic-pitch': await c.foldActivations([{ activation: model.sliceActivation(clip), rms: 1 }]) } : await c.spectral(clip);
      for (const method of Object.keys(ev))
        yield { ...row, reference: [...pcs].sort((x, y) => x - y).map((n) => NAMES[n]), notes, timing: 'stable', method, palette: 240,
          ...(await rankResult(ev[method], 240, good, mod(Math.min(...notes), 12))) };
    }
  }
}

const DEGREE = [0, 2, 4, 5, 7, 9, 11];
const HARTE = { ...CHORDS, 1: [0], 11: [0, 4, 7, 10, 2, 5], maj11: [0, 4, 7, 11, 2, 5], min11: [0, 3, 7, 10, 2, 5],
  13: [0, 4, 7, 10, 2, 5, 9], maj13: [0, 4, 7, 11, 2, 5, 9], min13: [0, 3, 7, 10, 2, 5, 9] };
function scaleDegree(s) {
  const m = /^([#b]*)(\d+)$/.exec(s);
  if (!m) throw new Error(`Unknown scale degree: ${s}`);
  return mod(DEGREE[mod(Number(m[2]) - 1, 7)] + (m[1].split('#').length - 1) - (m[1].split('b').length - 1), 12);
}
function parseHarte(s) {
  if (s === 'N' || s === 'X') return [null, new Set(), null];
  const slash = s.indexOf('/'), chord = slash < 0 ? s : s.slice(0, slash), inversion = slash < 0 ? '' : s.slice(slash + 1);
  const colon = chord.indexOf(':'), root = pitchClass(colon < 0 ? chord : chord.slice(0, colon)), part = colon < 0 ? '' : chord.slice(colon + 1);
  const m = /^([^()]*)(?:\(([^()]*)\))?$/.exec(part);
  if (!m) throw new Error(s);
  const [, quality, changes] = m;
  const intervals = new Set(quality ? HARTE[quality] : changes ? [0] : CHORDS.maj);
  for (const change of (changes ?? '').split(',')) {
    if (change.startsWith('*')) intervals.delete(scaleDegree(change.slice(1)));
    else if (change) intervals.add(scaleDegree(change));
  }
  return [root, new Set([...intervals].map((i) => (root + i) % 12)), (root + scaleDegree(inversion || '1')) % 12];
}

const unzip = (zip, ...rest) => execFileSync('unzip', [...rest, zip], { maxBuffer: 1 << 30 });
async function* guitarset(data) {
  const d = join(data, 'guitarset'), annotationZip = join(d, 'annotation.zip'), audioZip = join(d, 'audio_mono-mic.zip');
  const audios = new Map(unzip(audioZip, '-Z1').toString().split('\n').filter((n) => n && !n.startsWith('__MACOSX')).map((n) => [basename(n), n]));
  const jams = unzip(annotationZip, '-Z1').toString().split('\n').filter((n) => n.endsWith('_comp.jams') && !n.startsWith('__MACOSX')).sort();
  for (const path of jams) {
    const stem = basename(path, '.jams');
    const signal = await toSignal(readWav(execFileSync('unzip', ['-p', audioZip, audios.get(`${stem}_mic.wav`)], { maxBuffer: 1 << 30 })));
    const annotations = JSON.parse(execFileSync('unzip', ['-p', annotationZip, path], { maxBuffer: 1 << 30 }).toString()).annotations;
    const chords = annotations.filter((a) => a.namespace === 'chord');
    const [chart, played] = chords.sort((a, b) => Number(a.annotation_metadata.data_source.includes('manual verification')) - Number(b.annotation_metadata.data_source.includes('manual verification')));
    for (const [index, event] of played.data.entries()) {
      const start = event.time, dur = event.duration, t = start + 0.25 * dur, stop = start + dur;
      const chartValue = chart.data.find((x) => x.time <= t && t < x.time + x.duration).value;
      const short = signal.subarray(pyRound(t * SR), Math.min(pyRound(stop * SR), pyRound(t * SR) + SLICE));
      const segment = signal.subarray(pyRound(start * SR), pyRound(stop * SR));
      for (const [timing, features] of [['first', await c.spectral(short)], ['pooled', await c.analyze(segment)]])
        for (const method of ['chroma', 'nnls', 'fusion'])
          for (const [labelType, value] of [['chart', chartValue], ['performed', event.value]]) {
            const [r, pcs, bass] = parseHarte(value);
            const good = new Set(MASKS.flatMap((m, i) => (sameSet(m, pcs) && KEYS[i][0] === r ? [i] : [])));
            yield { id: `${stem}#${index}`, reference: value, label_type: labelType, timing, method, palette: 240, start, end: stop,
              ...(await rankResult(features[method], 240, good, labelType === 'performed' ? bass : null)) };
          }
    }
  }
}

function summarize(rows) {
  const groups = new Map(), excluded = new Map();
  for (const row of rows) {
    if ('excluded' in row) {
      excluded.set(row.excluded, (excluded.get(row.excluded) ?? 0) + 1);
      continue;
    }
    const key = ['method', 'palette', 'timing', 'label_type'].map((k) => String(row[k] ?? '')).join('/').replace(/\/+$/, '');
    if (!groups.has(key)) groups.set(key, {});
    const g = groups.get(key), add = (k, v) => (g[k] = (g[k] ?? 0) + v);
    if (row.reference === 'noise') {
      add('noise_lists', 1);
      continue;
    }
    add('n', 1);
    add('supported', Number(row.supported));
    const rank = row.rank || 10000;
    for (const k of [1, 3, 5]) add(`top${k}`, Number(rank <= k));
    if (row.bass_match !== null) add('top5_with_bass', Number(rank <= 5 && row.bass_match));
  }
  return { groups: Object.fromEntries([...groups].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))), excluded: Object.fromEntries(excluded) };
}

/** JSON with sorted keys, for comparing rows and totals whatever their key order. */
const canonical = (v) => JSON.stringify(v, (_, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
const jsonl = (name) => readFileSync(join(lab, 'results', name), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

const report = { runtime, resampler, lab, date: new Date().toISOString(), corpora: {} };

async function study(name, generator, engine) {
  const t0 = performance.now(), rows = [], tag = `${name}-${engine}`;
  for await (const row of generator(join(lab, 'data'), engine)) rows.push(row);
  const want = jsonl(`${tag}-rankings.jsonl`), totals = JSON.parse(readFileSync(join(lab, 'results', `${tag}.json`), 'utf8'));
  const key = (r) => [r.id, r.method, r.timing, r.palette, r.label_type ?? ''].join('|');
  const mine = new Map(rows.map((r) => [key(r), r]));
  const differing = [];
  let equal = 0;
  for (const r of want) {
    const m = mine.get(key(r));
    if (m && canonical(m) === canonical(r)) equal++;
    else differing.push({ want: r, got: m ?? null });
  }
  const summary = summarize(rows);
  const result = { rows: rows.length, lab_rows: want.length, equal, differing: differing.length, totals_equal: canonical(summary) === canonical(totals), seconds: (performance.now() - t0) / 1000 };
  // Gestures: one per ranked id (a file, a quartet window, a GuitarSet event), equal when every row of it is.
  const gestures = new Map(), wrong = new Set(differing.map((d) => d.want));
  for (const r of want) if (!('excluded' in r)) gestures.set(r.id, (gestures.get(r.id) ?? true) && !wrong.has(r));
  result.gestures = gestures.size;
  result.equal_gestures = [...gestures.values()].filter(Boolean).length;
  report.corpora[tag] = { ...result, differences: differing.slice(0, 50), summary };
  log(`${tag}: ${equal}/${want.length} rows equal, totals ${result.totals_equal ? 'equal' : 'DIFFER'}`, { gestures: `${result.equal_gestures}/${result.gestures}`, seconds: result.seconds.toFixed(1) });
  for (const d of differing.slice(0, 10)) log(`${tag} differs`, { want: JSON.stringify(d.want), got: JSON.stringify(d.got) });
}

async function profile() {
  const t0 = performance.now(), data = join(lab, 'data');
  const seen = new Set(), templates = [], validation = [];
  for (const path of files(join(data, 'profile'))) {
    const bytes = readFileSync(path), tag = Number(basename(path, '.wav').split('_').pop()), label = chordName(isolatedLabel(path));
    seen.add(createHash('sha256').update(bytes).digest('hex'));
    if ([1, 10, 19].includes(tag)) templates.push({ label, recording: readWav(bytes) });
    else if ([2, 11, 20].includes(tag)) validation.push({ label, recording: readWav(bytes) });
  }
  if (templates.length !== 72 || validation.length !== 72 || seen.size !== 144) throw new Error('Unexpected calibration split or duplicate files');
  const fitted = await c.learnProfile({ templates, validation });
  const trainHashes = seen.size, tests = [];
  for (const path of files(join(data, 'isolated'))) {
    const idx = isolatedLabel(path);
    if (idx === null) continue;
    const bytes = readFileSync(path), digest = createHash('sha256').update(bytes).digest('hex');
    if (seen.has(digest)) throw new Error(`Duplicated recording: ${path}`);
    seen.add(digest);
    const p = await c.profileProbabilities(fitted, readWav(bytes));
    const ranking = p.map((_, i) => i).sort((a, b) => p[b] - p[a] || a - b);
    tests.push({ id: basename(path), reference: chordName(idx), rank: ranking.indexOf(idx) + 1, top5: ranking.slice(0, 5).map(chordName),
      mass5: pairwise(ranking.slice(0, 5).map((i) => p[i])), labelled_probability: p[idx] });
  }
  const summary = { palette: 24, train: 72, validation: 72, distinct_files: seen.size, tested: tests.length, train_and_validation_hashes: trainHashes,
    temperature: fitted.temperature, top1: tests.filter((r) => r.rank === 1).length, top3: tests.filter((r) => r.rank <= 3).length,
    top5: tests.filter((r) => r.rank <= 5).length, mean_top5_mass: pairwise(tests.map((r) => r.mass5)) / tests.length };
  const want = jsonl('profile-rankings.jsonl'), totals = JSON.parse(readFileSync(join(lab, 'results/profile.json'), 'utf8'));
  let equal = 0, mass = 0, prob = 0;
  const differing = [];
  want.forEach((r, i) => {
    const m = tests[i];
    if (m && m.id === r.id && m.reference === r.reference && m.rank === r.rank && canonical(m.top5) === canonical(r.top5)) equal++;
    else differing.push({ want: r, got: m });
    mass = Math.max(mass, Math.abs(m.mass5 - r.mass5));
    prob = Math.max(prob, Math.abs(m.labelled_probability - r.labelled_probability));
  });
  const counts = ['palette', 'train', 'validation', 'distinct_files', 'tested', 'train_and_validation_hashes', 'top1', 'top3', 'top5'];
  const fender = JSON.parse(readFileSync(join(root, 'tests/fixtures/analysis/chords/fender-majmin.json'), 'utf8'));
  const templateDiff = Math.max(...fitted.templates.flatMap((label, i) => label.flatMap((t, j) => t.map((v, k) => Math.abs(v - fender.templates[i][j][k])))));
  report.corpora.profile = { rows: tests.length, lab_rows: want.length, equal, differing: differing.length, differences: differing.slice(0, 20),
    counts_equal: counts.every((k) => summary[k] === totals[k]), temperature: summary.temperature, lab_temperature: totals.temperature,
    temperature_relative_difference: summary.temperature / totals.temperature - 1, mean_top5_mass: summary.mean_top5_mass, lab_mean_top5_mass: totals.mean_top5_mass,
    max_mass5_difference: mass, max_labelled_probability_difference: prob, max_template_difference: templateDiff, summary, seconds: (performance.now() - t0) / 1000 };
  log(`profile: ${equal}/${want.length} rows equal, counts ${report.corpora.profile.counts_equal ? 'equal' : 'DIFFER'}`, {
    temperature: `${summary.temperature} vs ${totals.temperature}`, mass5: mass.toExponential(2), probability: prob.toExponential(2), templates: templateDiff.toExponential(2) });
}

async function speed() {
  const paths = files(join(lab, 'data/isolated'));
  const takes = await Promise.all(paths.map(async (p) => {
    const wav = readWav(readFileSync(p));
    return { wav, signal: { sampleRate: SR, channels: [await c.toAnalysisRate(wav)] } };
  }));
  const time = async (input, engine = 'fusion') => {
    const ms = [];
    for (let r = 0; r <= rounds; r++)
      for (const take of takes) {
        const t = performance.now();
        await c.rankAudio(input(take), { engine });
        if (r) ms.push(performance.now() - t);
      }
    ms.sort((a, b) => a - b);
    return { median_ms: ms[ms.length >> 1], p95_ms: ms[Math.floor(0.95 * ms.length)] };
  };
  const analysis = await time((t) => t.signal), whole = await time((t) => t.wav), neural = await time((t) => t.wav, 'basic-pitch');
  report.speed = { gestures: takes.length, rounds, from_22050: analysis, from_file_rate: whole, basic_pitch_from_file_rate: neural,
    wasm_bytes: readFileSync(join(root, 'wasm/analysis/chords.wasm')).length, basic_pitch_wasm_bytes: readFileSync(join(root, 'wasm/analysis/basic_pitch.wasm')).length };
  log('speed per gesture, fusion', { from_22050: `${analysis.median_ms.toFixed(2)}/${analysis.p95_ms.toFixed(2)} ms`, from_file: `${whole.median_ms.toFixed(2)}/${whole.p95_ms.toFixed(2)} ms`, runtime });
  log('speed per gesture, basic-pitch', { from_file: `${neural.median_ms.toFixed(2)}/${neural.p95_ms.toFixed(2)} ms`, runtime });
}

log('chords-eval', { runtime, resampler, lab });
for (const name of corpora) {
  if (name === 'profile') await profile();
  else if (['isolated', 'cantoria', 'guitarset'].includes(name)) {
    for (const engine of engines) {
      if (engine === 'neural' && name === 'guitarset') continue; // Basic Pitch was trained on GuitarSet; the lab skips it
      await study(name, { isolated, cantoria, guitarset }[name], engine);
    }
  }
  else throw new Error(`unknown corpus ${name}`);
}
if (rounds > 0) await speed();
if (out) writeFileSync(out, JSON.stringify(report, null, 1) + '\n');
