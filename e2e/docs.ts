// e2e of the docs site: rebuilds it into tmp/ and fails when the committed docs/ differs (run `make docs`), then serves
// docs/ as GitHub Pages does, without COOP or COEP headers, and drives it in Chromium: the service worker must isolate
// the page, and every card must play sound offline and live; the tools must find the recordings' chords, notes and
// taps; and the page must request nothing from another origin. Results go to output/e2e-docs.json.
//
//     bun e2e/docs.ts [--only=<path>,...] [--no-build]
//
// VERIFIED: passes with Chromium 151 (Playwright 1.62.0) on 2026-12-05.
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { chromium } from 'playwright';
import { serveDocs } from '../scripts/serve-docs.ts';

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

// A static server like GitHub Pages, the one `make start` runs: files only, no isolation headers.
const server = serveDocs(docs, 0);

interface Run { card: string; mode: string; ok: boolean; status: string; peak: number; ms: number }
const runs: Run[] = [];
// Chromium's fake capture device stands in for a microphone (a beep), and its permission prompt is answered yes.
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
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
  /** Presses Stop when a demo plays; the button is disabled while nothing does (requested 2026-12-05). */
  const stopAll = async () => {
    const stop = page.locator('[data-action="stop-all"]');
    if (await stop.isEnabled()) await stop.click();
    await page.waitForFunction(() => (window as { __docs?: { session: string | null } }).__docs?.session === null && (document.querySelector('[data-action="stop-all"]') as HTMLButtonElement).disabled);
  };

  /** Clicks a card's button and waits for its session and for sound at the master; the status line says the rest. */
  async function exercise(path: string, mode: 'offline' | 'live', press?: string): Promise<Run> {
    const id = `#${path.replace('/', '-')}`, t0 = Date.now();
    await stopAll();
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
    // No event button is pressed: live modulators play Render's event pattern on their own (requested 2026-12-05, the
    // envelope and trigger_random were silent until Gate or Note on was pressed).
    await exercise(card, 'offline');
    await exercise(card, 'live');
  }
  await stopAll();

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
  // The analyzers take the microphone: live from the stream, and Render records a take first (requested 2026-12-05).
  if (!only || only.includes('analysis/fft')) {
    await select('keys');
    await page.selectOption('#analysis-fft [data-card-input]', 'mic');
    await stopAll();
    await page.click('#analysis-fft [data-action="live"]');
    const streamed = await page.waitForFunction(() => /Live: [1-9]\d* transforms/.test(document.querySelector('#analysis-fft [data-status]')?.textContent ?? ''), null, { timeout: 10_000 }).then(() => true, () => false);
    checks.push(expect('fft live on the microphone', streamed, (await page.textContent('#analysis-fft [data-status]')) ?? ''));
    await stopAll();
    await page.click('#analysis-fft [data-action="offline"]');
    const took = await page.waitForFunction(() => /^\d+ transforms/.test(document.querySelector('#analysis-fft [data-status]')?.textContent ?? ''), null, { timeout: 20_000 }).then(() => true, () => false);
    checks.push(expect('fft renders a microphone take', took, (await page.textContent('#analysis-fft [data-status]')) ?? ''));
    // A take that finishes after another card started does not replace that card's session (review finding,
    // 2026-12-05: the superseded check counted starts per card).
    await stopAll();
    await page.click('#analysis-fft [data-action="offline"]');
    await exercise('effects/chorus', 'live');
    await page.waitForTimeout(5_500);
    const kept = (await state()).session;
    checks.push(expect('a late microphone take does not replace a newer session', kept === 'effects/chorus:live', String(kept)));
    await stopAll();
    await page.selectOption('#analysis-fft [data-card-input]', '');
  }
  // The gate audibly closes at its preset on its own input, the plucks: the user found no setting with an effect on the
  // dense page recordings (2026-12-05). Share of sounding 20 ms blocks the render takes down by 20 dB or more.
  if (!only || only.includes('effects/gate')) {
    await exercise('effects/gate', 'offline');
    const gated = await page.evaluate(async () => {
      const wav = async (url: string, float: boolean) => {
        const v = new DataView(await (await fetch(url)).arrayBuffer()), n = (v.byteLength - 44) / (float ? 8 : 4);
        return Float32Array.from({ length: n }, (_, i) => (float ? v.getFloat32(44 + 8 * i, true) : v.getInt16(44 + 4 * i, true) / 32768));
      };
      const x = await wav('./audio/plucks.wav', false), y = await wav(document.querySelector<HTMLAnchorElement>('#effects-gate [data-action="download"]')!.href, true);
      let closed = 0, blocks = 0;
      for (let a = 0; a + 960 <= x.length; a += 960) {
        let ei = 0, eo = 0;
        for (let i = a; i < a + 960; i++) { ei += x[i]! ** 2; eo += y[i]! ** 2; }
        if (ei < 960e-6) continue;
        blocks++;
        if (eo < ei / 100) closed++;
      }
      return closed / blocks;
    });
    checks.push(expect('the gate closes on the plucks', gated > 0.15, gated.toFixed(3)));
  }
  // A delay line's card plays the dry input beside the delayed one, so the echo is heard (requested 2026-12-05).
  if (!only || only.includes('effects/delay_line')) {
    await exercise('effects/delay_line', 'offline');
    const label = (await page.textContent('#effects-delay_line [data-screen-label]')) ?? '';
    checks.push(expect('the delay line plays dry plus delayed', label.includes('dry input plus'), label));
  }
  // loudness_match runs after a compressor with the dry input as its reference: the matched render is within 1 LU of
  // the dry input while the compressed one is not (requested 2026-12-05).
  if (!only || only.includes('utilities/loudness_match')) {
    await select('keys');
    await exercise('utilities/loudness_match', 'offline');
    const text = await result('utilities/loudness_match');
    const [dryL, procL, matchL] = [...text.matchAll(/(-?\d+\.\d) LUFS/g)].map((m) => Number(m[1]));
    checks.push(expect('loudness_match brings the compressed input back to the dry loudness', Math.abs(matchL! - dryL!) <= 1 && Math.abs(procL! - dryL!) > 1, text));
  }
  // legato_filter drives a synth: legato on lets fewer note-ons through than off, so fewer envelope restarts are heard.
  if (!only || only.includes('utilities/legato_filter')) {
    await exercise('utilities/legato_filter', 'offline');
    const off = await result('utilities/legato_filter');
    await page.click('#utilities-legato_filter [data-param="legato"]');
    const changed = await page.waitForFunction((before) => document.querySelector('#utilities-legato_filter [data-result]')?.textContent !== before, off, { timeout: 10_000 }).then(() => true, () => false);
    const on = await result('utilities/legato_filter');
    const out = (t: string) => Number(/(\d+) out/.exec(t)?.[1] ?? NaN);
    checks.push(expect('legato on lets fewer note-ons through', changed && out(on) < out(off), `${off} | ${on}`));
    await page.click('#utilities-legato_filter [data-param="legato"]');
  }
  // Every distortion type has its own knob and renders through Vital's section around the module (requested 2026-12-05).
  if (!only || only.includes('effects/distortion')) {
    for (const [type, name] of ['soft clip', 'hard clip', 'linear fold', 'sine fold', 'bit crush', 'down sample'].entries()) {
      await page.selectOption('#effects-distortion [data-param="type"]', String(type));
      const panel = await page.isVisible(`#effects-distortion [data-mode="${type}"]`);
      await exercise('effects/distortion', 'offline');
      const text = await result('effects/distortion');
      checks.push(expect(`distortion ${name} has its own knob and renders`, panel && text.startsWith(name), text));
    }
    await page.selectOption('#effects-distortion [data-param="type"]', '0');
  }
  // The upsampler card shows its job, oversampling: a distortion at 48 kHz against the same between the upsampler and
  // the decimator (asked 2026-12-05 why the card aliased: alone at one rate the module is a sample and hold).
  if (!only || only.includes('filters/upsampler')) {
    await exercise('filters/upsampler', 'offline');
    const text = await result('filters/upsampler');
    checks.push(expect('the upsampler card compares plain and oversampled distortion', text.includes('oversampled ×4'), text));
  }
  // noise knows six colors (requested 2026-12-05); velvet's density knob shows only while velvet is selected.
  if (!only || only.includes('producers/noise')) {
    const density = '#producers-noise [data-when]';
    const hiddenFirst = !(await page.isVisible(density));
    await page.selectOption('#producers-noise [data-param="color"]', '5');
    const shownForVelvet = await page.isVisible(density);
    const run = await exercise('producers/noise', 'offline');
    checks.push(expect('velvet noise shows its density and sounds', hiddenFirst && shownForVelvet && run.ok, `${hiddenFirst} ${shownForVelvet} ${run.status}`));
    await page.selectOption('#producers-noise [data-param="color"]', '0');
  }
  // A new input restarts a live run on it instead of stopping it (a review finding, 2026-12-05).
  if (!only || only.includes('effects/chorus')) {
    await select('keys');
    await exercise('effects/chorus', 'live');
    await select('voice');
    // The old run stays the session until the new one starts, so wait for the new run's status line.
    const restarted = await page.waitForFunction(() => document.querySelector('#effects-chorus [data-status]')?.textContent?.endsWith('· voice'), null, { timeout: 15_000 }).then(() => true, () => false);
    const session = (await state()).session ?? '';
    const status = (await page.textContent('#effects-chorus [data-status]')) ?? '';
    checks.push(expect('a new input restarts a live run', restarted && session === 'effects/chorus:live', `${session} ${status}`));
  }
  await stopAll();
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
