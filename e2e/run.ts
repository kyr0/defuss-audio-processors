// e2e: build and pack the library, install the tarball in a clean consumer, render input/e2e.wav offline in Node and
// transcribe the taps of input/tap-example.wav and the notes of a synthesized sung phrase, rank the chord of
// input/c-major.wav, run examples/drum-enhance.mjs in Node and Bun on the taps and check the WAV file API, type-check
// a consumer against the declarations, then run every processor live in Chromium against its offline render, play a
// graph → rings → processor → rings → graph chain, round-trip the FFT and detect the example's taps, the phrase's
// notes, the guitar take's chord and key and a click track's tempo in the page. Results go to output/.
// VERIFIED: passes with Chromium 151 (Playwright 1.62.0) on 2026-12-04.
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import { brotliDecompressSync } from 'node:zlib';
import { chromium } from 'playwright';

const root = resolve(import.meta.dir, '..');
const work = join(root, 'tmp/e2e');
const consumer = join(work, 'consumer');
const output = join(root, 'output');
const log = (msg: string, kv: Record<string, unknown> = {}) =>
  console.log(`${new Date().toISOString()} INFO ${msg}`, ...Object.entries(kv).map(([k, v]) => `${k}=${v}`));

function run(cmd: string[], cwd: string): string {
  const p = Bun.spawnSync(cmd, { cwd, stdout: 'pipe', stderr: 'pipe' });
  if (p.exitCode !== 0) throw new Error(`${cmd.join(' ')} failed (${p.exitCode}):\n${p.stdout}\n${p.stderr}`);
  return p.stdout.toString();
}

rmSync(work, { recursive: true, force: true });
mkdirSync(consumer, { recursive: true });
mkdirSync(output, { recursive: true });
run(['bun', 'run', 'build'], root);
run(['bun', 'pm', 'pack', '--destination', work, '--quiet'], root);
const tarball = readdirSync(work).find((f) => f.endsWith('.tgz'))!;
log('packed', { tarball });
writeFileSync(join(consumer, 'package.json'), JSON.stringify({ name: 'consumer', private: true, type: 'module' }));
run(['bun', 'add', join(work, tarball)], consumer);
// the views' optional peer, as an app that uses them installs it (the version the package names)
// the views' optional peers: defuss for the components, defuss-dson, defuss-storage and defuss-store for patches
const peers = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).peerDependencies as Record<string, string>;
run(['bun', 'add', '--exact', ...['defuss', 'defuss-dson', 'defuss-storage', 'defuss-store'].map((n) => `${n}@${peers[n]}`)], consumer);
// and the instrument packages, the optional peers producers/dm909 and dm808 (the drum machines), lm1 (the workstation)
// and jl8000, la303, ls101 and vaccine_b (the synths) load: the versions this package develops with
const INSTRUMENT_PACKAGES = ['defuss-drum-machine', 'defuss-music-workstation', 'defuss-va-synth'];
const devs = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).devDependencies as Record<string, string>;
run(['bun', 'add', ...INSTRUMENT_PACKAGES.map((n) => (devs[n]!.startsWith('file:') ? devs[n]!.slice(5) : `${n}@${devs[n]}`))], consumer);
cpSync(join(root, 'e2e/consumer'), consumer, { recursive: true });
for (const file of ['tap-example.wav', 'tap-example-profile.json', 'c-major.wav']) cpSync(join(root, 'input', file), join(consumer, file));
// the LM-1's collection: the first the installed defuss-music-workstation publishes for the web (Libre Studio,
// dist/libre.dmw.br), unpacked as a Node app would
const published = join(consumer, 'node_modules/defuss-music-workstation/dist');
const [libre] = JSON.parse(readFileSync(join(published, 'collections.json'), 'utf8')) as { url: string }[];
writeFileSync(join(consumer, 'lm1.dmw'), brotliDecompressSync(readFileSync(join(published, basename(libre!.url)))));
// The page's import map lists every export of the installed package, so new modules need no page edit.
const pkg = JSON.parse(readFileSync(join(consumer, 'node_modules/defuss-audio-processors/package.json'), 'utf8'));
// (the views, ./ui/*, are a pattern export that Node resolves; the page imports none of them)
const imports = Object.fromEntries(Object.entries(pkg.exports as Record<string, { import: string }>).filter(([key]) => !key.includes('*')).map(([key, e]) => [
  `defuss-audio-processors${key.slice(1)}`, `./node_modules/defuss-audio-processors/${e.import.slice(2)}`]));
// and the script exports of the packages modules come from (defuss-reverb, which defuss_reverb loads; the drum machine), as
// installed beside it
for (const dep of [...Object.keys(pkg.dependencies ?? {}), ...INSTRUMENT_PACKAGES]) {
  const own = JSON.parse(readFileSync(join(consumer, 'node_modules', dep, 'package.json'), 'utf8')) as { exports: Record<string, string | { import?: string }> };
  for (const [key, e] of Object.entries(own.exports))
    if (!key.includes('*') && typeof e === 'object' && e.import) imports[`${dep}${key.slice(1)}`] = `./node_modules/${dep}/${e.import.slice(2)}`;
}
// defuss-reverb's graph entry (its Wasm URL) loads its rings, which import ringbuf.js by name: its ES build, as installed
// (0.4.0's exports name a dist/index.mjs it does not ship)
imports['ringbuf.js'] = './node_modules/ringbuf.js/dist/index.es.js';
const page = join(consumer, 'page.html');
writeFileSync(page, readFileSync(page, 'utf8').replace('IMPORT_MAP', JSON.stringify({ imports }, null, 2)));

const offline = JSON.parse(run(['node', 'offline.mjs', join(root, 'input/e2e.wav'), output], consumer).trim());
log('offline renders', { processors: Object.keys(offline).length });
if (!(offline.rackFile?.sameAsInline && offline.rackFile.presets?.join() === 'dark')) throw new Error(`rack file: ${JSON.stringify(offline.rackFile)}`);
log('rack file', { name: offline.rackFile.name, refused: offline.rackFile.refused });
// examples/drum-enhance.mjs from the installed package, in Node and in Bun, on the mono 24 kHz drum taps; then the
// WAV file API (readWav, writeWav, decodeWav, encodeWav) against the consumer's own decoder and the example's output
cpSync(join(root, 'examples/drum-enhance.mjs'), join(consumer, 'drum-enhance.mjs'));
const enhanced = ['node', 'bun'].map((runtime) => {
  const to = join(output, `drum-enhance-${runtime}.wav`);
  run([runtime, 'drum-enhance.mjs', join(root, 'input/tap-example.wav'), to], consumer);
  return to;
});
const files = JSON.parse(run(['node', 'files.mjs', join(root, 'input/tap-example.wav'), ...enhanced, output], consumer).trim());
const ex = files.example;
if (!(files.readWav && files.roundTrip && ex.channels === 2 && ex.frames === ex.inputFrames && ex.sampleRate === ex.inputRate && ex.finite && ex.rms > 1e-4 && ex.nodeIsBun))
  throw new Error(`WAV files or examples/drum-enhance.mjs: ${JSON.stringify(files)}`);
log('example and WAV files', { frames: ex.frames, rms: ex.rms.toFixed(4), nodeIsBun: ex.nodeIsBun });
run([join(root, 'node_modules/.bin/tsc'), '--noEmit', '--strict', '--noUncheckedIndexedAccess', '--module', 'NodeNext',
  '--target', 'ES2022', '--lib', 'ES2022,DOM', '--skipLibCheck', 'false', 'check.ts'], consumer);
log('consumer typecheck passed');
// The views render on the server in the consumer, tied to their module, with no input picker (e2e/consumer/ui.mjs).
const ui = JSON.parse(run(['node', 'ui.mjs'], consumer).trim());
if (!(ui.tiedToItsModule && ui.everyShownParam && ui.xyPad && ui.routing && ui.screens === 2 && !ui.inputPicker && ui.views === 85 && ui.unnamed.length === 0)) throw new Error(`views: ${JSON.stringify(ui)}`);
// MIDI into a producer and the MIDI transformer in the consumer
if (!(ui.midi.moved && ui.midi.repeated && ui.midi.voice && ui.midi.view)) throw new Error(`midi: ${JSON.stringify(ui.midi)}`);
// the recorders' view and stores in the consumer
if (!(ui.recorders.panel && ui.recorders.overdub && ui.recorders.midiFile)) throw new Error(`recorders: ${JSON.stringify(ui.recorders)}`);
// the patch components (./ui/patch/*) import, render and save a patch in the consumer
if (!(ui.patch.modules === 10 && ui.patch.editor && ui.patch.roundTrip && ui.patch.saved)) throw new Error(`patch components: ${JSON.stringify(ui.patch)}`);
// the curve edits (./ui/curve-edit) in the consumer
if (!ui.curveEdit) throw new Error('curve edits failed in the consumer');
log('consumer views rendered', ui);

const types: Record<string, string> = { '.html': 'text/html', '.mjs': 'text/javascript', '.js': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json', '.wav': 'audio/wav' };
const server = Bun.serve({
  port: 0,
  async fetch(request) {
    const path = join(consumer, decodeURIComponent(new URL(request.url).pathname));
    const file = Bun.file(path);
    if (!path.startsWith(consumer) || !(await file.exists())) return new Response('not found', { status: 404 });
    return new Response(file, {
      headers: {
        'content-type': types[extname(path)] ?? 'application/octet-stream',
        'cross-origin-opener-policy': 'same-origin',
        'cross-origin-embedder-policy': 'require-corp',
      },
    });
  },
});
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
try {
  const page = await browser.newPage();
  const problems: string[] = [];
  page.on('console', (m) => m.type() === 'error' && problems.push(`console: ${m.text()}`));
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('requestfailed', (r) => problems.push(`requestfailed: ${r.url()}`));
  page.on('response', (r) => r.status() >= 400 && problems.push(`HTTP ${r.status()}: ${r.url()}`));
  await page.goto(`http://127.0.0.1:${server.port}/page.html`);
  // on a timeout, say what the page reported: a page that fails to parse otherwise shows only the timeout
  await page.waitForFunction(() => (window as unknown as { __result?: unknown }).__result, null, { timeout: 60_000 })
    .catch((e: Error) => { throw new Error(`${e.message} page problems: ${problems.join('; ') || 'none'}`); });
  const result = await page.evaluate(() => (window as unknown as { __result: Record<string, unknown> }).__result);
  const report = { chromium: browser.version(), ...result, problems };
  writeFileSync(join(output, 'e2e-browser.json'), JSON.stringify(report, null, 2));
  log('browser run', { report: 'output/e2e-browser.json' });
  const runs = (result.runs ?? []) as { name: string; differing: number; position: number; frames: number; generator: boolean; drift?: number }[];
  const chain = result.chain as { rms: number; saturated: number; filtered: number; played: number; closed: boolean } | undefined;
  const modulated = result.modulated as { closed: number; open: number; after: number } | undefined;
  const rack = result.rack as { latency: number; differing: number; metered: boolean; rms: number } | undefined;
  const replaced = result.replaced as { differing: number; reply: unknown; offlineReply: unknown; stale: unknown; revision: number; playing: number; latency: number; swapped: boolean; afterClose: string } | undefined;
  const rackSampled = result.rackSampled as { differing: number; peak: number } | undefined;
  const telemetry = result.telemetry as { live: Record<string, Record<string, number>>; offline: Record<string, Record<string, number>> } | undefined;
  const cabled = result.cabled as { uncabled: number | string; cabled: number | string } | undefined;
  const fft = result.fft as { roundTrip: number } | undefined;
  // The page's taps, whole and streamed, must be the Node consumer's, frame for frame.
  const tapping = result.tapping as { frames: number[]; streamed: number[] } | undefined;
  const nodeFrames = JSON.stringify(offline.tapping.frames);
  // The page's sung notes, whole and streamed, must be the Node consumer's.
  const sung = result.sung as { notes: number[]; streamed: number[] } | undefined;
  const nodeNotes = JSON.stringify(offline.sung.notes);
  // The page's chord lists, whole and streamed, and Basic Pitch's sine activations must be the Node consumer's.
  const chords = result.chords as { whole: string[]; fusion: string[]; streamed: string[]; notes: string[]; sine: number[] } | undefined;
  const nodeChords = JSON.stringify(offline.chords.whole), nodeNoteChords = JSON.stringify(offline.chords.notes);
  // The page's key of the guitar take and tempo of the click track, whole and streamed, must be the Node consumer's.
  const key = result.key as { best: { key: string; camelot: string; score: number }; streamed: string } | undefined;
  const tempo = result.tempo as { bpm: number; beatOffset: number; streamed: number } | undefined;
  // The synths live: silent until their notes, loud with them; the LA-303's cutoff cable brightens the same notes; the
  // Vaccine B asks for the user's firmware.
  type Played = { quiet: number; loud: number; dark?: number; bright?: number };
  const played = result.instruments as { la303: Played; ls101: Played; jl8000: Played; vaccine_b: string } | undefined;
  const sounded = (p: Played | undefined) => !!p && p.quiet < 1e-3 && p.loud > 0.01;
  const failures = [
    ...problems,
    ...((result.errors as string[]) ?? []),
    ...(runs.length === result.expectedRuns ? [] : [`expected ${result.expectedRuns} live runs, got ${runs.length}`]),
    ...(fft && fft.roundTrip < 1e-6 ? [] : [`fft round trip in Chromium: ${JSON.stringify(fft)}`]),
    ...(played && sounded(played.la303) && sounded(played.ls101) && sounded(played.jl8000) && played.la303.bright! > 1.5 * played.la303.dark! && /needs your firmware image/.test(played.vaccine_b)
      ? [] : [`instruments live: ${JSON.stringify(played)}`]),
    ...(tapping && JSON.stringify(tapping.frames) === nodeFrames && JSON.stringify(tapping.streamed) === nodeFrames ? [] : [`taps in Chromium ${JSON.stringify(tapping)}, in Node ${nodeFrames}`]),
    ...(sung && JSON.stringify(sung.notes) === nodeNotes && JSON.stringify(sung.streamed) === nodeNotes ? [] : [`sung notes in Chromium ${JSON.stringify(sung)}, in Node ${nodeNotes}`]),
    ...(chords && JSON.stringify(chords.whole) === nodeChords && JSON.stringify(chords.streamed) === nodeChords && JSON.stringify(chords.notes) === nodeNoteChords &&
      JSON.stringify(chords.fusion) === JSON.stringify(offline.chords.fusion) && JSON.stringify(chords.sine) === JSON.stringify(offline.chords.sine)
      ? [] : [`chords in Chromium ${JSON.stringify(chords)}, in Node ${JSON.stringify(offline.chords)}`]),
    // A processor consumes exactly its input; a generator keeps running on the audio clock past the compared frames.
    ...runs.filter((r) => r.differing !== 0 || (r.generator ? r.position < r.frames : r.position !== r.frames)).map((r) => `${r.name}: ${r.differing} samples differ, position ${r.position}`),
    // a generator's frames follow the context's clock from Live.first (plans/2026-12-09_22-58_midi-producers-transformer.md M2)
    ...runs.filter((r) => r.generator && !r.name.endsWith('swap') && !(Math.abs(r.drift ?? NaN) <= 256)).map((r) => `${r.name}: Live.first plus its position is ${r.drift} frames off the context's clock`),
    ...(chain && chain.rms > 0.01 && chain.saturated > 0 && chain.filtered > 0 && chain.played > 0 ? [] : [`graph chain silent: ${JSON.stringify(chain)}`]),
    // Live.close() and Bridge.close() stop their nodes (process() returns false): the counters stand still after
    ...(chain?.closed ? [] : [`closed chain still running: ${JSON.stringify(chain)}`]),
    // a modulation of 1 opens the lowpass to the top of its turn; ending it closes the filter again
    ...(modulated && modulated.closed > 0.005 && modulated.open > 2 * modulated.closed && modulated.after < 1.5 * modulated.closed ? [] : [`modulation did not move the cutoff: ${JSON.stringify(modulated)}`]),
    // a rack played live in an OfflineAudioContext equals its offline render after its latency (plans/01 A3)
    ...(rack && rack.latency === 2047 && rack.differing === 0 && rack.metered && rack.rms > 0.01 ? [] : [`live rack differs from its offline render: ${JSON.stringify(rack)}`]),
    // a live limiter's gain reduction equals the offline reading over the same frames (plans/01 A3 telemetry)
    // a rack's sample player plays its recording live as offline, every sample (plans/01 A3 assets)
    ...(rackSampled && rackSampled.differing === 0 && rackSampled.peak > 0.1 ? [] : [`live rack sample differs: ${JSON.stringify(rackSampled)}`]),
    ...(telemetry && JSON.stringify(telemetry.live) === JSON.stringify(telemetry.offline) && (telemetry.live.lim?.gainReduction ?? 0) > 0.9 ? [] : [`live telemetry differs: ${JSON.stringify(telemetry)}`]),
    // a live rack replaced while it plays equals RackSlot offline, the swap on its frame, a stale revision refused (plans/01 A3)
    ...(replaced && replaced.differing === 0 && replaced.swapped && JSON.stringify(replaced.reply) === JSON.stringify({ ok: true, revision: 1, frame: 12000 }) &&
      JSON.stringify(replaced.offlineReply) === JSON.stringify(replaced.reply) && JSON.stringify(replaced.stale) === JSON.stringify({ ok: false, revision: 0 }) &&
      replaced.revision === 1 && replaced.playing === 1 && replaced.latency === 2047 && replaced.afterClose === 'rack: closed' ? [] : [`live rack replacement differs: ${JSON.stringify(replaced)}`]),
    // a set due at frame 192 lands there with and without a cable on its parameter (plans/01 A1)
    ...(cabled?.uncabled === 192 && cabled.cabled === 192 ? [] : [`a set due at frame 192 landed elsewhere: ${JSON.stringify(cabled)}`]),
    ...(key && JSON.stringify(key.best) === JSON.stringify(offline.key.best) && key.streamed === offline.key.streamed ? [] : [`key in Chromium ${JSON.stringify(key)}, in Node ${JSON.stringify(offline.key.best)}`]),
    ...(tempo && tempo.bpm === offline.tempo.bpm && tempo.beatOffset === offline.tempo.beatOffset && tempo.streamed === offline.tempo.streamed ? [] : [`tempo in Chromium ${JSON.stringify(tempo)}, in Node ${JSON.stringify(offline.tempo)}`]),
  ];
  if (failures.length) {
    console.error(failures.join('\n'));
    process.exitCode = 1;
  } else log('e2e passed', { live: runs.map((r) => r.name).join(','), chainRms: chain!.rms.toFixed(3), modulated: `${modulated!.closed.toFixed(3)}>${modulated!.open.toFixed(3)}>${modulated!.after.toFixed(3)}`, taps: tapping!.frames.length, sungNotes: sung!.notes.join(' '), chords: chords!.whole.join(' '), key: key!.best.key, bpm: tempo!.bpm.toFixed(3) });
} finally {
  await browser.close();
  server.stop(true);
}
