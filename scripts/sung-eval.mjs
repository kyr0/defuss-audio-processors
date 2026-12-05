// SPDX-License-Identifier: GPL-3.0-or-later
// The sung-note accumulator (src/analysis/sung_notes.ts) on the single-voice stems of the Cantoría dataset (Cuesta and
// Gómez, Zenodo 10.5281/zenodo.5878677, CC BY-NC 4.0, so no excerpt is committed), against the reference notes of the
// chord-ranking prototype, and its speed in whatever runtime runs this file (needs `make wasm`):
//   node scripts/sung-eval.mjs [--prototype=<plans/defuss-chord-ranking>] [--rounds=N] [--out=file.json]
//   bun scripts/sung-eval.mjs ...
// Reads <prototype>/data/cantoria (fetched by the prototype's fetch.py): Audio/Cantoria_<piece>_<S|A|T|B>.wav and the
// pYIN and CREPE tracks F0_pyin/ and F0_crepe/; and <prototype>/results/cantoria-neural-rankings.jsonl.
// Reference: study.py's `cantoria` and `stable_note`, ported below and checked window by window against the JSONL:
// 300 ms windows every 0.5 s; a part's note is the rounded mean of pYIN and CREPE where both are voiced (pYIN
// probability >= 0.15, CREPE confidence >= 0.5) and agree within 0.45 semitones, when at least 18 of the 30 frames
// (10 ms apart) are and one note holds max(18, 75%) of them; a window is stable when all four parts have a note and
// the notes span three or more pitch classes.
// Reports: (a) per part and stable window, whether the accumulator returns exactly the reference note; (b) whether the
// four parts' notes give exactly the reference pitch-class set (the rank-1 pitch-class agreement of the symbolic
// ranker); (c) the lowest note against the reference bass; the same rules fed with the CREPE and pYIN tracks
// (pushPitch) to separate YIN's errors from the rules'; abstentions on part-windows without a reference note; longer
// windows of 1 and 2 s whose reference is one stable note; each rule switched off through its parameter; speed per
// second of audio over the twelve stems (653 s).
// VERIFIED: a run on 2026-12-05 at 02:08 UTC (Node 26.13.1 and Bun 1.4.3, equal results, load average near 6)
// reproduced all 327 windows of the JSONL (58 stable) and printed: (a) 232 of 232 exact, (b) 58 of 58, (c) 58 of 58,
// the same with the CREPE and the pYIN track; 416 of 483 nearly unvoiced part-windows abstained, and of the 67 notes
// there, 65 appear in the reference's agreeing frames; the 1 and 2 s windows gave the reference note every time, alone
// in 226 of 250 and 65 of 99, and none of their other notes is absent from the reference; 0.53 ms per second of audio.
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const option = (name, fallback) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const prototype = resolve(option('prototype', join(root, 'plans/defuss-chord-ranking')));
const rounds = Number(option('rounds', 5));
const out = option('out', undefined);
const runtime = typeof Bun !== 'undefined' ? `bun ${Bun.version}` : `node ${process.version}`;
const log = (msg, kv = {}) => console.log(`${new Date().toISOString()} INFO ${msg}`, ...Object.entries(kv).map(([k, v]) => `${k}=${v}`));

const { SungNotes, combine, sungNotes } = await import(pathToFileURL(join(root, 'src/analysis/sung_notes.ts')).href);
const data = join(prototype, 'data/cantoria');
const PIECES = ['HCB', 'RRC', 'VBP'], PARTS = ['S', 'A', 'T', 'B'], RATE = 44100;
if (!existsSync(join(data, 'Audio'))) {
  console.log(`${new Date().toISOString()} WARN Cantoria data not found, nothing evaluated data=${data}`);
  process.exit(0);
}

/** 16-bit PCM mono WAV (the stems) as float. */
function readWav(path) {
  const b = readFileSync(path), v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WAVE') throw new Error(`${path}: not a WAV file`);
  let fmt, data;
  for (let p = 12; p + 8 <= b.length;) {
    const id = b.toString('ascii', p, p + 4), size = v.getUint32(p + 4, true);
    if (id === 'fmt ') fmt = { format: v.getUint16(p + 8, true), channels: v.getUint16(p + 10, true), rate: v.getUint32(p + 12, true), bits: v.getUint16(p + 22, true) };
    else if (id === 'data') data = { offset: p + 8, size };
    p += 8 + size + (size & 1);
  }
  if (!fmt || !data || fmt.format !== 1 || fmt.channels !== 1 || fmt.bits !== 16 || fmt.rate !== RATE)
    throw new Error(`${path}: expected 16-bit PCM mono at ${RATE} Hz`);
  const x = new Float32Array(data.size >> 1);
  for (let i = 0; i < x.length; i++) x[i] = v.getInt16(data.offset + 2 * i, true) / 32768;
  return x;
}

const readTrack = (path) => {
  const rows = readFileSync(path, 'utf8').trim().split('\n').map((l) => l.split(',').map(Number));
  return { t: Float64Array.from(rows, (r) => r[0]), f: Float64Array.from(rows, (r) => r[1]), c: Float64Array.from(rows, (r) => r[2]) };
};

/** study.py `nearest`: the track row nearest to `time` (ties to the left), from numpy's searchsorted. */
function nearest(track, time) {
  const { t } = track;
  let lo = 0, hi = t.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (t[mid] < time) lo = mid + 1;
    else hi = mid;
  }
  const right = Math.min(Math.max(lo, 1), t.length - 1), left = right - 1;
  return time - t[left] <= t[right] - time ? left : right;
}

/** numpy rint: round half to even. */
const rint = (x) => {
  const r = Math.round(x);
  return r - x === 0.5 && r % 2 !== 0 ? r - 1 : r;
};

/** study.py `stable_note` over `times`, with its minimum count 18 (of 30 frames) as a parameter for longer windows. */
function stableNote(pyin, crepe, times, minCount = 18) {
  const a = [], b = [];
  for (const time of times) {
    const p = nearest(pyin, time), c = nearest(crepe, time);
    if (pyin.f[p] > 0 && crepe.f[c] > 0 && pyin.c[p] >= 0.15 && crepe.c[c] >= 0.5) {
      a.push(69 + 12 * Math.log2(pyin.f[p] / 440));
      b.push(69 + 12 * Math.log2(crepe.f[c] / 440));
    }
  }
  if (a.length < minCount) return { note: null, good: a.length };
  const counts = new Map();
  let agree = 0;
  for (let i = 0; i < a.length; i++) {
    if (!(Math.abs(a[i] - b[i]) <= 0.45)) continue;
    agree++;
    const n = rint(0.5 * (a[i] + b[i]));
    counts.set(n, (counts.get(n) ?? 0) + 1);
  }
  if (agree < minCount) return { note: null, good: a.length };
  let note = null, count = 0;
  for (const [n, k] of counts)
    if (k > count) {
      note = n;
      count = k;
    }
  return { note: count >= Math.max(minCount, 0.75 * agree) ? note : null, good: a.length };
}

const times = (t, frames) => Array.from({ length: frames }, (_, k) => t + 0.01 * k);

/** Per rounded note, the frames of `times` where pYIN and CREPE are voiced and agree within 0.45 semitones, as in
 * stable_note: the reference's support for a note the accumulator returns. */
function support(pyin, crepe, times) {
  const counts = new Map();
  for (const time of times) {
    const p = nearest(pyin, time), c = nearest(crepe, time);
    if (!(pyin.f[p] > 0 && crepe.f[c] > 0 && pyin.c[p] >= 0.15 && crepe.c[c] >= 0.5)) continue;
    const a = 69 + 12 * Math.log2(pyin.f[p] / 440), b = 69 + 12 * Math.log2(crepe.f[c] / 440);
    if (!(Math.abs(a - b) <= 0.45)) continue;
    const n = rint(0.5 * (a + b));
    counts.set(n, (counts.get(n) ?? 0) + 1);
  }
  return counts;
}
/** How the reference supports a returned note: held (at least 12 agreeing frames, the accumulator's own minimum of
 * 120 ms), brief (1 to 11) or absent (none). */
const supportOf = (counts, midi) => {
  const k = counts.get(midi) ?? 0;
  return k >= 12 ? 'held' : k > 0 ? 'brief' : 'absent';
};

// Stems, tracks and the reference windows.
const pieces = {};
for (const piece of PIECES) {
  pieces[piece] = PARTS.map((part) => ({
    audio: readWav(join(data, 'Audio', `Cantoria_${piece}_${part}.wav`)),
    pyin: readTrack(join(data, 'F0_pyin', `Cantoria_${piece}_${part}.csv`)),
    crepe: readTrack(join(data, 'F0_crepe', `Cantoria_${piece}_${part}.csv`)),
  }));
}
const recorded = new Map(readFileSync(join(prototype, 'results/cantoria-neural-rankings.jsonl'), 'utf8').trim().split('\n')
  .map((l) => JSON.parse(l)).map((r) => [r.id, r]));
const windows = [];
for (const piece of PIECES) {
  const seconds = pieces[piece][0].audio.length / RATE;
  for (let k = 0; k * 0.5 < seconds - 0.3 + 1e-8; k++) {
    const t = k * 0.5, refs = pieces[piece].map((p) => stableNote(p.pyin, p.crepe, times(t, 30)));
    const notes = refs.map((r) => r.note), pcs = new Set(notes.map((n) => ((n % 12) + 12) % 12));
    const excluded = notes.includes(null) ? 'unstable/unvoiced' : pcs.size < 3 ? 'under three pitch classes' : undefined;
    windows.push({ id: `${piece}@${t.toFixed(1)}`, piece, t, notes, good: refs.map((r) => r.good), excluded });
  }
}
const reproduced = windows.filter((w) => {
  const r = recorded.get(w.id);
  return r && r.excluded === w.excluded && (w.excluded || JSON.stringify(r.notes) === JSON.stringify(w.notes));
}).length;
const stable = windows.filter((w) => !w.excluded);
log('reference windows', { windows: windows.length, reproduced: `${reproduced}/${recorded.size}`, stable: stable.length });

const clip = (piece, part, t, seconds) => pieces[piece][part].audio.subarray(Math.round(t * RATE), Math.round((t + seconds) * RATE));

/** Pitch frames of a track inside [t, t + seconds) as pushPitch input. */
function frames(track, t, seconds, minConfidence) {
  const f = [], c = [];
  for (let i = 0; i < track.t.length; i++)
    if (track.t[i] >= t - 1e-9 && track.t[i] < t + seconds - 1e-9) {
      f.push(track.f[i] > 0 ? track.f[i] : 0);
      c.push(track.c[i] >= minConfidence ? 1 : 0);
    }
  return [f, c];
}
async function fromTrack(track, t, seconds, hop, minConfidence) {
  const s = await SungNotes.open({ sampleRate: RATE, hop, voicing: 0.5 });
  s.pushPitch(...frames(track, t, seconds, minConfidence));
  return s.finish();
}

/** exact: one note, the reference; extra: the reference and others; octave: no reference, but it an octave away;
 * wrong: other notes only; none: no note. */
const verdict = (notes, ref) => {
  const midis = notes.map((n) => n.midi);
  if (midis.length === 1 && midis[0] === ref) return 'exact';
  if (midis.includes(ref)) return 'extra';
  if (!midis.length) return 'none';
  return midis.some((m) => Math.abs(m - ref) === 12) ? 'octave' : 'wrong';
};
const tally = (list) => list.reduce((o, k) => ((o[k] = (o[k] ?? 0) + 1), o), {});
const pc = (m) => ((m % 12) + 12) % 12;
const sameSet = (a, b) => a.size === b.size && [...a].every((x) => b.has(x));

const count = (a) => a.filter(Boolean).length;

// Longer windows of 1 and 2 s every 0.5 s whose reference (stable_note over 100 or 200 frames, its minimum count
// scaled to 60%) is one stable note; found once for all variants.
const long = [];
for (const seconds of [1, 2])
  for (const piece of PIECES)
    for (let k = 0; k * 0.5 < pieces[piece][0].audio.length / RATE - seconds + 1e-8; k++)
      for (let p = 0; p < 4; p++) {
        const t = k * 0.5, part = pieces[piece][p], frames = Math.round(seconds * 100);
        const ref = stableNote(part.pyin, part.crepe, times(t, frames), 0.6 * frames).note;
        if (ref !== null) long.push({ seconds, piece, p, t, ref, counts: support(part.pyin, part.crepe, times(t, frames)) });
      }

/** The checks for one parameter variant; `source(w, p)` gives the notes of part p in stable window w. */
async function evaluate(options, source = (w, p) => sungNotes(clip(w.piece, p, w.t, 0.3), { sampleRate: RATE, ...options }), all = true) {
  const verdicts = [], perPart = PARTS.map(() => []), sets = [], lowest = [], lowestPc = [], detail = [];
  for (const w of stable) {
    const results = [];
    for (let p = 0; p < 4; p++) {
      const r = await source(w, p), v = verdict(r.notes, w.notes[p]);
      results.push(r);
      verdicts.push(v);
      perPart[p].push(v);
      detail.push({ id: w.id, part: PARTS[p], reference: w.notes[p], notes: r.notes.map((n) => n.midi), verdict: v });
    }
    const joined = combine(results), ref = new Set(w.notes.map(pc)), got = new Set(joined.notes.map((n) => pc(n.midi)));
    sets.push(sameSet(ref, got));
    lowest.push(joined.lowest === Math.min(...w.notes));
    lowestPc.push(joined.lowest !== null && pc(joined.lowest) === pc(Math.min(...w.notes)));
  }
  const result = {
    partWindows: { total: verdicts.length, ...tally(verdicts) },
    perPart: Object.fromEntries(PARTS.map((part, p) => [part, tally(perPart[p])])),
    pitchClassSets: count(sets), lowest: count(lowest), lowestPitchClass: count(lowestPc), detail,
  };
  if (!all) return result;
  // Part-windows of all windows whose part has no reference note: voiced in under 18 frames, or voiced but unstable.
  result.unstable = {};
  for (const w of windows)
    for (let p = 0; p < 4; p++) {
      if (w.notes[p] !== null) continue;
      const { notes } = await sungNotes(clip(w.piece, p, w.t, 0.3), { sampleRate: RATE, ...options });
      const a = (result.unstable[w.good[p] < 18 ? 'unvoiced' : 'voicedUnstable'] ??= { partWindows: 0, abstained: 0, held: 0, brief: 0, absent: 0 });
      a.partWindows++;
      if (!notes.length) a.abstained++;
      const counts = support(pieces[w.piece][p].pyin, pieces[w.piece][p].crepe, times(w.t, 30));
      for (const n of notes) a[supportOf(counts, n.midi)]++;
    }
  result.longer = {};
  for (const x of long) {
    const { notes } = await sungNotes(clip(x.piece, x.p, x.t, x.seconds), { sampleRate: RATE, ...options });
    const a = (result.longer[`${x.seconds}s`] ??= { total: 0, exact: 0, extra: 0, octave: 0, wrong: 0, none: 0, held: 0, brief: 0, absent: 0 });
    a.total++;
    a[verdict(notes, x.ref)]++;
    for (const n of notes) if (n.midi !== x.ref) a[supportOf(x.counts, n.midi)]++;
  }
  return result;
}

const results = {};
results.yin = await evaluate({});
results.crepe = await evaluate({}, (w, p) => fromTrack(pieces[w.piece][p].crepe, w.t, 0.3, 0.01, 0.5), false);
results.pyin = await evaluate({}, (w, p) => fromTrack(pieces[w.piece][p].pyin, w.t, 0.3, 256 / 22050, 0.15), false);
for (const [name, r] of Object.entries(results)) {
  const { total, ...verdicts } = r.partWindows;
  log(`${name === 'yin' ? 'audio through YIN' : `${name} track through pushPitch`}: (a) part-windows`, { total, ...verdicts });
  for (const part of PARTS) log(`  part ${part}`, r.perPart[part]);
  log(`  (b) pitch-class sets equal to the reference`, { windows: `${r.pitchClassSets}/${stable.length}` });
  log(`  (c) lowest note equal to the reference bass`, { midi: `${r.lowest}/${stable.length}`, pitchClass: `${r.lowestPitchClass}/${stable.length}` });
}
const y = results.yin;
for (const [kind, a] of Object.entries(y.unstable))
  log(`part-windows without a reference note, ${kind === 'unvoiced' ? 'under 18 voiced frames' : 'voiced but unstable'} (notes by reference support)`, a);
for (const [seconds, a] of Object.entries(y.longer))
  log(`windows of ${seconds} with one stable reference note (other notes by reference support)`, a);

// Ablations: each rule switched off through its parameter, on the same checks; then two defaults moved (sensitivity).
const variants = {
  'no smoothing (smoothing 0: per-frame rounding)': { smoothing: 0 },
  'no band (band 50 cents: plain rounding)': { band: 50 },
  'almost no duration rule (minDuration 0.02 s)': { minDuration: 0.02 },
  'no voicing gate (voicing 0)': { voicing: 0 },
  'sensitivity: YIN threshold 0.15': { threshold: 0.15 },
  'sensitivity: voicing 0.8': { voicing: 0.8 },
};
const ablations = {};
const line = (r) => ({
  exact: `${r.partWindows.exact ?? 0}/232`, sets: `${r.pitchClassSets}/58`, lowest: `${r.lowest}/58`,
  long1: `${r.longer['1s'].exact}/${r.longer['1s'].total}`, long2: `${r.longer['2s'].exact}/${r.longer['2s'].total}`,
  unvoicedNotes: r.unstable.unvoiced.held + r.unstable.unvoiced.brief + r.unstable.unvoiced.absent,
  absentNotes: r.unstable.unvoiced.absent + r.unstable.voicedUnstable.absent + r.longer['1s'].absent + r.longer['2s'].absent,
});
log('ablations (absentNotes: notes the reference never shows, over unstable and longer windows)', {});
log('  defaults', line(y));
for (const [name, options] of Object.entries(variants)) {
  const r = await evaluate(options);
  ablations[name] = line(r);
  log(`  ${name}`, ablations[name]);
}

// Speed: sungNotes over all twelve stems per round, after one untimed round.
const stems = PIECES.flatMap((piece) => pieces[piece].map((p) => p.audio));
const seconds = stems.reduce((s, x) => s + x.length, 0) / RATE;
const pass = async () => {
  for (const x of stems) await sungNotes(x, { sampleRate: RATE });
};
await pass();
const ms = [];
for (let r = 0; r < rounds; r++) {
  const t0 = performance.now();
  await pass();
  ms.push(performance.now() - t0);
}
ms.sort((a, b) => a - b);
const median = ms[Math.floor(ms.length / 2)];
const wasmBytes = statSync(join(root, 'wasm/analysis/sung_notes.wasm')).size;
const speed = { seconds: +seconds.toFixed(2), rounds, medianMs: +median.toFixed(1), msPerSecond: +(median / seconds).toFixed(3), realtime: Math.round((seconds * 1000) / median) };
log(`speed (${runtime})`, { ...speed, wasmBytes });

if (out) {
  const { detail, ...yin } = y;
  writeFileSync(out, JSON.stringify({ runtime, date: new Date().toISOString(), reproduced, stable: stable.length, yin,
    crepe: { ...results.crepe, detail: undefined }, pyin: { ...results.pyin, detail: undefined }, ablations, speed, wasmBytes, detail }, null, 2));
  log('written', { out });
}
