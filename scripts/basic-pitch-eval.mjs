// Basic Pitch port (c/analysis/basic_pitch.h) against onnxruntime on the chord-ranking corpora, and its speed, in
// whatever runtime runs this file (needs make wasm/analysis/basic_pitch.wasm, and the references below):
//   node scripts/basic-pitch-eval.mjs [--rounds=N] [--out=file.json] [--skip-speed] [--skip-corpus] [--ab=a.wasm,b.wasm,...]
//   bun scripts/basic-pitch-eval.mjs ...
// References, recorded into tmp/basic-pitch/ (gitignored) from the prototype's data folder:
//   uv run --quiet scripts/basic-pitch-reference.py corpus plans/defuss-chord-ranking   (every isolated slice, pooled
//     and first, and the 58 stable Cantoria windows: inputs, onnxruntime's 172 x 88 rolls, numpy's pooled vectors)
//   uv run --quiet scripts/basic-pitch-reference.py float64 plans/defuss-chord-ranking  (optional: fixtures in float64)
//   uv run --quiet scripts/basic-pitch-reference.py speed plans/defuss-chord-ranking    (onnxruntime's timings)
// Equality: per corpus, the max and 99.9th percentile of |port - onnxruntime| over every activation of every roll
// (noteActivations), the same for the 88-value slice vectors (sliceActivation against numpy's pooling), and how many
// slice vectors change their argmax, their order of the notes above zero (with the widest reference gap between two
// notes the port flips), or which notes are zero.
// Speed: interleaved rounds in one process, the method of scripts/ab.mjs. Variants: the module with each exact rewrite
// off and on (the runtime switch basic_pitch_rewrites on one instance), and a scalar build of the same source
// without -msimd128 (compiled here into tmp/). Each round times every variant once on a 2 s window (one 12,128-sample
// slice) and on a pooled gesture (the five slices of the c-major fixture), the order rotating per round. --ab instead
// times the given builds against each other, all rewrites on (an A/B of two versions of the source).
// VERIFIED: runs on 2026-12-05 in Node 26.13.1 and Bun 1.4.3 printed the same equality figures, the ones
// c/analysis/basic_pitch.h quotes, and per-variant speed ratios (to all rewrites) within 5% of each other, under load.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const option = (name, fallback) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const flag = (name) => args.includes(`--${name}`);
const rounds = Number(option('rounds', 30)), WARMUP = 20;
const out = option('out', undefined);
const runtime = typeof Bun !== 'undefined' ? `bun ${Bun.version}` : `node ${process.version}`;
const log = (msg, kv = {}) => console.log(`${new Date().toISOString()} INFO ${msg}`, ...Object.entries(kv).map(([k, v]) => `${k}=${v}`));
const FRAMES = 172, NOTES = 88, SAMPLES = 43844;
const REWRITES = { frames: 1, sparse: 2, merge: 4, fft: 8 }, ALL = 15;

const floats = (file) => {
  const b = readFileSync(file);
  return new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4);
};
const instances = new Map();
/** The instance of the build in `wasmFile`, one per file: variants of one build switch the rewrite mask on it before
 * each call. Bun 1.4.3 ran a module's 9th and later instances slower whatever they computed (the plain graph 28.4
 * against 22.4 ms as the 2nd instance; 2026-12-05), so an instance per variant would time the creation order. */
async function instance(wasmFile, mask = ALL) {
  if (!instances.has(wasmFile)) {
    const ex = new WebAssembly.Instance(await WebAssembly.compile(readFileSync(wasmFile)), {}).exports;
    if (ex.basic_pitch_init() !== 0) throw new Error(`${wasmFile}: init failed`);
    instances.set(wasmFile, {
      ex,
      input: new Float32Array(ex.memory.buffer, ex.basic_pitch_input(), SAMPLES),
      output: new Float32Array(ex.memory.buffer, ex.basic_pitch_output(), FRAMES * NOTES),
    });
  }
  const { ex, input, output } = instances.get(wasmFile);
  return {
    notes: (x) => (ex.basic_pitch_rewrites(mask), input.set(x), ex.basic_pitch_notes(x.length), output),
    slice: (x) => (ex.basic_pitch_rewrites(mask), input.set(x), ex.basic_pitch_slice(x.length), output.subarray(0, NOTES)),
  };
}
const wasmFile = join(root, 'wasm/analysis/basic_pitch.wasm');
const result = { runtime, date: new Date().toISOString(), module_bytes: readFileSync(wasmFile).length };

/** Order of the notes above zero, by descending value then note (a stable argsort). */
const order = (v) => Array.from(v.keys()).filter((g) => v[g] > 0).sort((a, b) => v[b] - v[a] || a - b);
const argmax = (v) => v.reduce((best, x, g) => (x > v[best] ? g : best), 0);
const quantile = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];

function compare(name, cases, blob, port) {
  const rollErrors = new Float32Array(cases.length * FRAMES * NOTES), sliceErrors = new Float32Array(cases.length * NOTES);
  let argmaxChanges = 0, orderChanges = 0, zeroChanges = 0, flippedGap = 0, worst = { error: 0 };
  cases.forEach((c, i) => {
    const x = blob.subarray(c.input, c.input + c.length), ort = blob.subarray(c.output, c.output + FRAMES * NOTES);
    const pooled = blob.subarray(c.activation, c.activation + NOTES);
    const roll = port.notes(x);
    for (let k = 0; k < roll.length; k++) {
      const e = (rollErrors[i * FRAMES * NOTES + k] = Math.abs(roll[k] - ort[k]));
      if (e > worst.error) worst = { error: e, id: c.id, slice: c.slice, frame: Math.floor(k / NOTES), note: k % NOTES };
    }
    const v = Float32Array.from(port.slice(x));
    for (let g = 0; g < NOTES; g++) sliceErrors[i * NOTES + g] = Math.abs(v[g] - pooled[g]);
    argmaxChanges += argmax(v) !== argmax(pooled);
    const [a, b] = [order(v), order(pooled)];
    if (a.join() !== b.join()) {
      orderChanges++;
      // the widest reference gap between two notes whose order the port flips
      for (const x of b) for (const y of b) if (pooled[x] > pooled[y] && v[x] < v[y]) flippedGap = Math.max(flippedGap, pooled[x] - pooled[y]);
    }
    zeroChanges += v.some((x, g) => (x === 0) !== (pooled[g] === 0));
  });
  rollErrors.sort();
  sliceErrors.sort();
  const row = {
    cases: cases.length,
    roll_max: rollErrors.at(-1), roll_p999: quantile(rollErrors, 0.999), worst,
    slice_max: sliceErrors.at(-1), slice_p999: quantile(sliceErrors, 0.999),
    argmax_changes: argmaxChanges, order_changes: orderChanges, max_flipped_gap: flippedGap, zero_set_changes: zeroChanges,
  };
  log(`equality ${name}`, { ...row, worst: JSON.stringify(worst) });
  return row;
}

if (!flag('skip-corpus')) {
  const dir = join(root, 'tmp/basic-pitch');
  if (!existsSync(join(dir, 'corpus.json'))) throw new Error('no tmp/basic-pitch/corpus.json: run scripts/basic-pitch-reference.py corpus first');
  const { cases, provenance } = JSON.parse(readFileSync(join(dir, 'corpus.json'), 'utf8'));
  const blob = floats(join(dir, 'corpus.f32')), port = await instance(wasmFile);
  result.reference = provenance;
  result.equality = {
    isolated_first: compare('isolated first', cases.filter((c) => c.corpus === 'isolated' && c.slice === 0), blob, port),
    isolated_pooled: compare('isolated pooled', cases.filter((c) => c.corpus === 'isolated'), blob, port),
    cantoria: compare('cantoria', cases.filter((c) => c.corpus === 'cantoria'), blob, port),
  };
  // The committed fixtures, with the float64 evaluation of the graph as a third opinion when recorded.
  const fx = join(root, 'tests/fixtures/analysis/basic_pitch');
  const fixtures = JSON.parse(readFileSync(join(fx, 'cases.json'), 'utf8')).cases, fblob = floats(join(fx, 'cases.f32'));
  const f64 = existsSync(join(dir, 'float64.f32')) ? floats(join(dir, 'float64.f32')) : null;
  const maxDiff = (a, b) => a.reduce((m, x, k) => Math.max(m, Math.abs(x - b[k])), 0);
  result.fixtures = fixtures.map((c, i) => {
    const roll = Float32Array.from(port.notes(fblob.subarray(c.input, c.input + c.length)));
    const ort = fblob.subarray(c.output, c.output + FRAMES * NOTES), ref = f64?.subarray(i * FRAMES * NOTES, (i + 1) * FRAMES * NOTES);
    const row = { name: c.name, port_ort: maxDiff(roll, ort), ...(ref && { port_float64: maxDiff(roll, ref), ort_float64: maxDiff(ort, ref) }) };
    log('fixture', row);
    return row;
  });
}

function build(name, flags) {
  const sdk = process.env.WASI_SDK || spawnSync('mise', ['where', 'github:WebAssembly/wasi-sdk'], { cwd: root }).stdout.toString().trim();
  mkdirSync(join(root, 'tmp'), { recursive: true });
  const file = join(root, 'tmp', `basic_pitch-${name}.wasm`);
  const cc = spawnSync(join(sdk, 'bin/clang'), ['--target=wasm32-wasip1', '-std=c11', '-O3', '--no-wasm-opt', ...flags, '-fno-slp-vectorize', '-DNDEBUG',
    '-Wall', '-Wextra', '-Werror', '-o', file, 'wasm/analysis/basic_pitch.c', 'c/pffft/pffft.c', '-nostartfiles', '-Wl,--no-entry',
    '-Wl,--gc-sections', '-Wl,--strip-all', '-Wl,-z,stack-size=16384', '-lm'], { cwd: root });
  if (cc.status !== 0) throw new Error(`${name} build failed: ${cc.stderr}`);
  return file;
}

if (!flag('skip-speed')) {
  const fx = join(root, 'tests/fixtures/analysis/basic_pitch');
  const fixtures = JSON.parse(readFileSync(join(fx, 'cases.json'), 'utf8')).cases, fblob = floats(join(fx, 'cases.f32'));
  const gesture = fixtures.filter((c) => c.name.startsWith('c-major pooled')).map((c) => fblob.slice(c.input, c.input + c.length));
  const ab = option('ab', undefined)?.split(',').map((f) => [f, resolve(f), ALL]);
  const scalar = ab ? null : build('scalar', []);
  const variants = (ab ?? [
    ['all rewrites, SIMD', wasmFile, ALL], ['plain graph, SIMD', wasmFile, 0],
    ...Object.entries(REWRITES).map(([k, bit]) => [`without ${k}`, wasmFile, ALL & ~bit]),
    ...Object.entries(REWRITES).map(([k, bit]) => [`only ${k}`, wasmFile, bit]),
    ['all rewrites, scalar build', scalar, ALL],
  ]).map(([name, file, mask]) => ({ name, file, mask, window: [], pooled: [] }));
  for (const v of variants) v.port = await instance(v.file, v.mask);
  for (const v of variants) for (let i = 0; i < WARMUP; i++) v.port.slice(gesture[i % gesture.length]);
  for (let r = 0; r < rounds; r++)
    for (let k = 0; k < variants.length; k++) {
      const v = variants[(k + r) % variants.length];
      let t = performance.now();
      v.port.slice(gesture[0]);
      v.window.push(performance.now() - t);
      t = performance.now();
      for (const s of gesture) v.port.slice(s);
      v.pooled.push(performance.now() - t);
    }
  const median = (a) => a.slice().sort((x, y) => x - y)[a.length >> 1];
  const p95 = (a) => a.slice().sort((x, y) => x - y)[Math.floor(0.95 * (a.length - 1))];
  const ortFile = join(root, 'tmp/basic-pitch/speed-ort.json');
  const ort = existsSync(ortFile) ? JSON.parse(readFileSync(ortFile, 'utf8')) : null;
  const base = variants[0];
  result.speed = {
    rounds, slices: gesture.length, onnxruntime: ort,
    variants: variants.map((v) => {
      const row = {
        name: v.name, mask: v.mask, window_ms: median(v.window), window_p95_ms: p95(v.window), pooled_ms: median(v.pooled),
        pooled_p95_ms: p95(v.pooled), ratio_to_all: median(v.window) / median(base.window),
        ...(ort && { onnxruntime_over_port_window: ort.window_ms / median(v.window), onnxruntime_over_port_pooled: ort.pooled_ms / median(v.pooled) }),
      };
      log('speed', row);
      return row;
    }),
  };
}

if (out) {
  writeFileSync(out, JSON.stringify(result, null, 1) + '\n');
  log('wrote', { out });
}
