// Records the reference for the tap detector port by running the ORIGINAL, defuss-drum-machine's tapping code, on the
// evaluation of tests/analysis/tapping/evaluate.mjs and on the e2e example input/tap-example.wav:
//   node scripts/tapping-reference.mjs [<defuss-drum-machine dir>] [--out=<file>]
// The directory defaults to plans/defuss-drum-machine (gitignored; it needs its built dist/ and engines/tap-fft.wasm). Writes tests/fixtures/analysis/tapping/reference.json: every tap list and profile with the
// original's result tables, plus provenance (command, date, runtime, SHA-256 of the original's source files and of
// the fixtures), so the tests compare the port without the gitignored code. Runs the original as it ships, under Node.
// VERIFIED: a rerun on 2026-12-04 at 23:50 UTC reproduced the committed reference.json except its provenance date
// and duration (87 cases, 1,827 taps, 26 profiles).
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { evaluate, tapRow } from '../tests/analysis/tapping/evaluate.mjs';

const root = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const dir = resolve(args.find((a) => !a.startsWith('--')) ?? join(root, 'plans/defuss-drum-machine'));
const out = resolve(args.find((a) => a.startsWith('--out='))?.slice(6) ?? join(root, 'tests/fixtures/analysis/tapping/reference.json'));
if (!existsSync(join(dir, 'dist/tapping.js'))) throw new Error(`${dir}: no dist/tapping.js; build defuss-drum-machine first`);

const original = await import(pathToFileURL(join(dir, 'dist/tapping.js')).href);
const { Spectrum } = await import(pathToFileURL(join(dir, 'dist/tapping/spectrum.js')).href);
const impl = { ...original, spectrum: (rate) => Spectrum.open(rate) };

const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const files = (folder, pattern) => readdirSync(join(dir, folder)).filter((f) => pattern.test(f)).sort().map((f) => join(folder, f));
const sources = [
  ...files('src/tapping', /\.ts$/), 'src/tapping.ts', 'native/tap_fft.c', 'scripts/build-tap.py', 'engines/tap-fft.wasm',
  ...files('dist/tapping', /\.js$/), 'dist/tapping.js', 'tests/tapping.test.mjs', ...files('tests/tapping', /\.(mjs|json|md)$/),
  'demo/tap-example.wav', 'demo/tap-example-profile.json', 'package.json',
];
const fixtures = join(root, 'tests/fixtures/analysis/tapping');

const started = Date.now();
const run = await evaluate(impl);
// The e2e example: the original's own saved profile on its demo take (input/tap-example.wav, mono).
const example = readFileSync(join(root, 'input/tap-example.wav'));
const pcm = Float32Array.from({ length: example.readUInt32LE(40) / 2 }, (_, i) => example.readInt16LE(44 + 2 * i) / 32768);
run.profiles.example = JSON.parse(readFileSync(join(root, 'input/tap-example-profile.json'), 'utf8'));
run.cases.example = { profile: 'example', taps: (await original.detectTaps(pcm, run.profiles.example)).map(tapRow) };

const reference = {
  provenance: {
    command: `node scripts/tapping-reference.mjs ${relative(root, dir)}`,
    date: new Date().toISOString(),
    runtime: `node ${process.version} ${process.platform} ${process.arch}`,
    seconds: (Date.now() - started) / 1000,
    original: 'defuss-drum-machine 0.2.0 (the human\'s own code, AGPL-3.0-only there, relicensed by its author to GPL-3.0-or-later for this port; a copy without git history, so its files are identified by hash)',
    sources: Object.fromEntries(sources.map((f) => [f, sha(join(dir, f))])),
    fixtures: Object.fromEntries([
      ...readdirSync(fixtures).filter((f) => /\.(wav|json)$/.test(f) && f !== 'reference.json').sort().map((f) => [`tests/fixtures/analysis/tapping/${f}`, sha(join(fixtures, f))]),
      ['input/tap-example.wav', sha(join(root, 'input/tap-example.wav'))],
      ['input/tap-example-profile.json', sha(join(root, 'input/tap-example-profile.json'))],
    ]),
    tapRow: ['frame', 'reportedFrame', 'velocity', 'snrDb', 'similarity', 'lowHighDb'],
  },
  results: run.results,
  errors: run.errors,
  profiles: run.profiles,
  cases: run.cases,
};
writeFileSync(out, JSON.stringify(reference) + '\n');
const taps = Object.values(run.cases).reduce((n, c) => n + c.taps.length, 0);
console.log(`${new Date().toISOString()} INFO reference recorded out=${relative(root, out)} cases=${Object.keys(run.cases).length} taps=${taps} profiles=${Object.keys(run.profiles).length} seconds=${reference.provenance.seconds}`);
