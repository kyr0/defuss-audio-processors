// e2e of the docs site: rebuilds it into tmp/ and fails when the committed docs/ differs (run `make docs`), then serves
// docs/ as GitHub Pages does, without COOP or COEP headers, and drives it in Chromium: the service worker must isolate
// the page, and every card must play sound offline and live; the tools must find the recordings' chords, notes and
// taps; and the page must request nothing from another origin. Results go to output/e2e-docs.json.
//
//     bun e2e/docs.ts [--only=<path>,...] [--no-build]
//
// VERIFIED: passes with Chromium 151 (Playwright 1.62.0) on 2026-12-05.
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import { chromium } from 'playwright';

const root = resolve(import.meta.dir, '..');
const docs = join(root, 'docs');
const fresh = join(root, 'tmp/docs-build');
const args = process.argv.slice(2);
const only = args.find((a) => a.startsWith('--only='))?.slice(7).split(',');
const log = (msg: string, kv: Record<string, unknown> = {}) =>
  console.log(`${new Date().toISOString()} INFO ${msg}`, ...Object.entries(kv).map(([k, v]) => `${k}=${v}`));

/** Every file below `dir`, as paths relative to it. */
function files(dir: string): string[] {
  const walk = (d: string): string[] => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]));
  return walk(dir).map((f) => relative(dir, f)).sort();
}

const failures: string[] = [];
if (!args.includes('--no-build')) {
  const p = Bun.spawnSync(['bun', 'scripts/build-docs.ts', fresh, '--no-package'], { cwd: root, stdout: 'pipe', stderr: 'pipe' });
  if (p.exitCode !== 0) throw new Error(`docs build failed:\n${p.stdout}\n${p.stderr}`);
  const a = files(docs), b = files(fresh);
  const stale = [...new Set([...a, ...b])].filter((f) => !a.includes(f) || !b.includes(f) || !readFileSync(join(docs, f)).equals(readFileSync(join(fresh, f))));
  if (stale.length) failures.push(`docs/ is stale (run make docs): ${stale.slice(0, 8).join(', ')}${stale.length > 8 ? ` and ${stale.length - 8} more` : ''}`);
  log('docs freshness', { files: b.length, stale: stale.length });
}

const types: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.wav': 'audio/wav', '.woff2': 'font/woff2', '.txt': 'text/plain' };
// A static server like GitHub Pages: files only, no isolation headers.
const server = Bun.serve({
  port: 0,
  async fetch(request) {
    let path = decodeURIComponent(new URL(request.url).pathname);
    if (path.endsWith('/')) path += 'index.html';
    const file = Bun.file(join(docs, path));
    if (!join(docs, path).startsWith(docs) || !(await file.exists())) return new Response('not found', { status: 404 });
    return new Response(file, { headers: { 'content-type': types[extname(path)] ?? 'application/octet-stream' } });
  },
});

interface Run { card: string; mode: string; ok: boolean; status: string; peak: number; ms: number }
const runs: Run[] = [];
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const problems: string[] = [];
  page.on('console', (m) => m.type() === 'error' && problems.push(`console: ${m.text()}`));
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('response', (r) => r.status() >= 400 && problems.push(`HTTP ${r.status()}: ${r.url()}`));
  // The page loads its own files only: no font service, CDN or analytics.
  const origin = `http://127.0.0.1:${server.port}`;
  page.on('request', (r) => !r.url().startsWith(origin) && !r.url().startsWith('blob:') && !r.url().startsWith('data:') && problems.push(`third-party request: ${r.url()}`));
  await page.goto(`${origin}/`);
  await page.waitForFunction(() => (window as unknown as { __docs?: { ready: boolean } }).__docs?.ready, null, { timeout: 30_000 });
  // The service worker's one reload happens before the app is ready on a first visit; wait for the isolated page.
  await page.waitForFunction(() => crossOriginIsolated, null, { timeout: 15_000 }).catch(() => failures.push('the service worker did not isolate the page'));
  await page.waitForFunction(() => (window as unknown as { __docs?: { ready: boolean } }).__docs?.ready, null, { timeout: 30_000 });
  const cards = (await page.evaluate(() => (window as unknown as { __docs: { cards: string[] } }).__docs.cards)).filter((c) => !only || only.includes(c));
  log('page ready', { cards: cards.length, isolated: await page.evaluate(() => crossOriginIsolated) });

  const state = () => page.evaluate(() => (window as unknown as { __docs: { session: string | null; peak: number } }).__docs);
  const select = (input: string) => page.selectOption('#dap-source', input);

  /** Clicks a card's button and waits for its session and for sound at the master; the status line says the rest. */
  async function exercise(path: string, mode: 'offline' | 'live', press?: string): Promise<Run> {
    const id = `#${path.replace('/', '-')}`, t0 = Date.now();
    await page.click('[data-action="stop-all"]');
    await page.evaluate(() => { (window as unknown as { __docs: { peak: number } }).__docs.peak = 0; });
    await page.locator(`${id} [data-action="${mode}"]`).scrollIntoViewIfNeeded();
    await page.click(`${id} [data-action="${mode}"]`);
    const started = await page.waitForFunction(([p, m]) => (window as unknown as { __docs: { session: string | null } }).__docs.session === `${p}:${m}`, [path, mode], { timeout: 20_000 }).then(() => true, () => false);
    if (press) await page.dispatchEvent(`${id} [data-event="${press}"]`, 'pointerdown', { pointerId: 1 });
    if (press && !(await page.$(`${id} [data-event="${press}"][data-hold]`))) await page.click(`${id} [data-event="${press}"]`);
    const sounded = started && (await page.waitForFunction(() => (window as unknown as { __docs: { peak: number } }).__docs.peak > 1e-3, null, { timeout: 6_000 }).then(() => true, () => false));
    await page.waitForTimeout(mode === 'live' ? 600 : 300);
    const status = (await page.textContent(`${id} [data-status]`)) ?? '';
    const error = await page.$(`${id} [data-status][data-error]`);
    const run = { card: path, mode, ok: started && sounded && !error, status, peak: (await state()).peak, ms: Date.now() - t0 };
    if (!run.ok) failures.push(`${path} ${mode}: ${started ? '' : 'no session; '}${sounded ? '' : 'silent; '}${status}`);
    runs.push(run);
    return run;
  }

  for (const card of cards) {
    const press = card === 'modulators/envelope' ? 'gate' : card === 'modulators/trigger_random' || card === 'utilities/portamento_slope' ? 'noteOn' : undefined;
    await exercise(card, 'offline');
    await exercise(card, 'live', press);
  }
  await page.click('[data-action="stop-all"]');

  // What the tools find on the recordings made for them.
  const result = (path: string) => page.textContent(`#${path.replace('/', '-')} [data-result]`).then((t) => t ?? '');
  const expect = (what: string, ok: boolean, got: string) => { if (!ok) failures.push(`${what}: got ${got.slice(0, 200)}`); return { what, ok, got: got.slice(0, 300) }; };
  const checks = [];
  if (!only || only.includes('analysis/chords')) {
    await select('keys');
    await exercise('analysis/chords', 'offline');
    const pills = await page.$$eval('#analysis-chords [data-result] .dap-pills .badge', (b) => b.map((x) => x.textContent));
    checks.push(expect('chords of keys.wav', JSON.stringify(pills.slice(0, 4)) === JSON.stringify(['C:maj', 'A:min', 'F:maj', 'G:maj']), JSON.stringify(pills)));
  }
  if (!only || only.includes('analysis/sung_notes')) {
    await select('voice');
    await exercise('analysis/sung_notes', 'offline');
    const text = await result('analysis/sung_notes');
    checks.push(expect('sung notes of voice.wav', text.includes('9 notes: E4 G4 A4 G4 E4 D4 C4 D4 E4'), text));
  }
  if (!only || only.includes('analysis/tapping')) {
    await select('groove');
    await exercise('analysis/tapping', 'offline');
    const text = await result('analysis/tapping');
    checks.push(expect('taps of groove.wav', /^\d+ taps/.test(text) && Number(text.split(' ')[0]) >= 16, text));
  }
  if (!only || only.includes('analysis/yin')) {
    await select('voice');
    await exercise('analysis/yin', 'live');
    await page.waitForTimeout(1500);
    const label = (await page.textContent('#analysis-yin [data-tacho="tuner"] .tacho-label')) ?? '';
    checks.push(expect('YIN tuner on voice.wav', /^[A-G]/.test(label.trim()), label));
  }
  // A new input restarts a live run on it instead of stopping it (a review finding, 2026-12-05).
  if (!only || only.includes('effects/chorus')) {
    await select('keys');
    await exercise('effects/chorus', 'live');
    await select('voice');
    const still = await page.waitForFunction(() => (window as unknown as { __docs: { session: string | null } }).__docs.session === 'effects/chorus:live', null, { timeout: 10_000 }).then(() => true, () => false);
    const status = (await page.textContent('#effects-chorus [data-status]')) ?? '';
    checks.push(expect('a new input restarts a live run', still && status.endsWith('voice'), `${still} ${status}`));
  }
  await page.click('[data-action="stop-all"]');
  failures.push(...problems);
  writeFileSync(join(root, 'output/e2e-docs.json'), JSON.stringify({ chromium: browser.version(), runs, checks, problems }, null, 2));
} finally {
  await browser.close();
  server.stop(true);
}
if (failures.length) {
  console.error(failures.join('\n'));
  process.exitCode = 1;
} else log('docs e2e passed', { runs: runs.length, slowest: runs.reduce((a, b) => (b.ms > a.ms ? b : a)).card });
