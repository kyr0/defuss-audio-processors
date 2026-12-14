// e2e of the docs site: rebuilds it into tmp/ and fails when the committed docs/ differs (run `make docs`), then serves
// docs/ as GitHub Pages does, without COOP or COEP headers, and drives it in Chromium: the service worker must isolate
// the page, and every card must play sound offline and live; the tools must find the recordings' chords, key, notes,
// taps and tempo; the sidechain compressor must duck the keys under the groove; and the page must request nothing from
// another origin. Results go to output/e2e-docs.json.
//
//     bun e2e/docs.ts [--only=<path>,...] [--no-build]
//
// VERIFIED: passes with Chromium 151 (Playwright 1.62.0) on 2026-12-05.
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { chromium } from 'playwright';
import { serveDocs } from '../scripts/serve-docs.ts';
import { powerAbove } from '../tests/dsp.ts';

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
  // The page loads its own files only: no font service, CDN or analytics. (The search's model and runtime come from
  // Hugging Face and jsDelivr once a reader opens it; the search check below turns them off with ?models=off.)
  const origin = `http://127.0.0.1:${server.port}`;
  page.on('request', (r) => !r.url().startsWith(origin) && !r.url().startsWith('blob:') && !r.url().startsWith('data:') && problems.push(`third-party request: ${r.url()}`));
  await page.goto(`${origin}/`);
  await page.waitForFunction(() => (window as unknown as { __docs?: { ready: boolean } }).__docs?.ready, null, { timeout: 30_000 });
  // The service worker's one reload happens before the app is ready on a first visit; wait for the isolated page.
  await page.waitForFunction(() => crossOriginIsolated, null, { timeout: 15_000 }).catch(() => failures.push('the service worker did not isolate the page'));
  await page.waitForFunction(() => (window as unknown as { __docs?: { ready: boolean } }).__docs?.ready, null, { timeout: 30_000 });
  const cards = (await page.evaluate(() => (window as unknown as { __docs: { cards: string[] } }).__docs.cards)).filter((c) => !only || only.includes(c));
  log('page ready', { cards: cards.length, isolated: await page.evaluate(() => crossOriginIsolated) });
  // Match loudness is on by default on every card that has it (requested 2026-12-05).
  // (the cards wait in templates until their route shows them)
  const [matchCount, matchOff] = await page.evaluate(() => {
    const all = [...document.querySelectorAll<HTMLTemplateElement>('template[data-view]')].flatMap((t) => [...t.content.querySelectorAll<HTMLInputElement>('input[data-match]')]);
    return [all.length, all.filter((e) => !e.checked).map((e) => e.id)] as const;
  });
  if (!matchCount || matchOff.length) failures.push(`match loudness is not on by default: ${matchCount ? matchOff.join(', ') : 'no switch'}`);

  const state = () => page.evaluate(() => (window as unknown as { __docs: { session: string | null; peak: number } }).__docs);
  /** Presses Stop when a demo plays; the button is disabled while nothing does (requested 2026-12-05). */
  const stopAll = async () => {
    const stop = page.locator('[data-action="stop-all"]');
    if (await stop.isEnabled()) await stop.click();
    await page.waitForFunction(() => (window as { __docs?: { session: string | null } }).__docs?.session === null && (document.querySelector('[data-action="stop-all"]') as HTMLButtonElement).disabled);
  };

  /** Clicks a card's button and waits for its session and for sound at the master; the status line says the rest. */
  // Since 2026-12-06 the page shows one card at a time (site/app.ts): a card is opened through its route first.
  const open = async (path: string) => {
    const ready = `#${path.replace('/', '-')}[data-ready]`;
    if (await page.$(ready)) return;
    await page.evaluate((p) => { location.hash = `#/${p}`; }, path);
    await page.waitForSelector(ready, { timeout: 10_000 });
  };
  const blankViews: string[] = [];
  async function exercise(path: string, mode: 'offline' | 'live', press?: string): Promise<Run> {
    await open(path);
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
    // a card with an input draws it on its before screen, beside its output, and the stereo imager its stereo field
    // (requested 2026-12-06)
    for (const view of [`${id} [data-before] canvas`, `${id} canvas[data-stereo-field]`]) {
      if (!started || !(await page.$(view))) continue;
      const drawn = await page.waitForFunction((s) => {
        const c = document.querySelector<HTMLCanvasElement>(s);
        if (!c || !c.width) return false;
        const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
        for (let i = 3; i < d.length; i += 4) if (d[i]) return true;
        return false;
      }, view, { timeout: 5_000 }).then(() => true, () => false);
      if (!drawn) blankViews.push(`${view} ${mode}`);
    }
    const run = { card: path, mode, ok: started && sounded && !error, status, peak: (await state()).peak, ms: Date.now() - t0 };
    if (!run.ok) failures.push(`${path} ${mode}: ${started ? '' : 'no session; '}${sounded ? '' : 'silent; '}${status}`);
    runs.push(run);
    return run;
  }

  for (const card of cards) {
    // the Vaccine B boots only the user's firmware, which no package carries: checked below for asking for it
    if (card === 'producers/vaccine_b') continue;
    // No event button is pressed: live modulators play Render's event pattern on their own (requested 2026-12-05, the
    // envelope and trigger_random were silent until Gate or Note on was pressed).
    await exercise(card, 'offline');
    await exercise(card, 'live');
  }
  await stopAll();
  // the Vaccine B's card shows its firmware field and, with no image chosen, says so instead of playing
  if (!only || only.includes('producers/vaccine_b')) {
    await open('producers/vaccine_b');
    const asked: Record<string, string> = {};
    for (const mode of ['offline', 'live'] as const) {
      await page.click(`#producers-vaccine_b [data-action="${mode}"]`);
      await page.waitForSelector('#producers-vaccine_b [data-status][data-error]', { timeout: 15_000 }).catch(() => {});
      asked[mode] = (await page.textContent('#producers-vaccine_b [data-status][data-error]').catch(() => null)) ?? '';
    }
    const field = await page.$$eval('#producers-vaccine_b input[type="file"][data-firmware]', (f) => f.length);
    if (!(field === 1 && Object.values(asked).every((t) => /needs your firmware image/.test(t))))
      failures.push(`producers/vaccine_b: no firmware field or no request for an image: ${JSON.stringify({ field, asked })}`);
  }

  // What the tools find on the recordings made for them.
  const result = (path: string) => page.textContent(`#${path.replace('/', '-')} [data-result]`).then((t) => t ?? '');
  const expect = (what: string, ok: boolean, got: string) => { if (!ok) failures.push(`${what}: got ${got.slice(0, 200)}`); return { what, ok, got: got.slice(0, 300) }; };
  const checks = [];
  // Requested 2026-12-06: the browser under the hero goes sections -> a section's modules -> one module and back, and
  // the page holds at most one card.
  if (!only) {
    await page.evaluate(() => { location.hash = '#/'; });
    await page.waitForFunction(() => document.querySelectorAll('.dap-section-card').length > 0);
    const sections = await page.$$eval('.dap-section-card', (a) => a.length);
    await page.click('.dap-see-all[href="#/producers"]');
    await page.waitForSelector('.dap-module-link[href="#/producers/sine"]');
    const modules = await page.$$eval('.dap-module-link', (a) => a.length);
    await page.click('.dap-module-link[href="#/producers/sine"]');
    await page.waitForSelector('#producers-sine[data-ready]');
    const cardsShown = await page.$$eval('.dap-card', (c) => c.length);
    await page.click('[data-back]');
    await page.waitForSelector('.dap-module-link[href="#/producers/sine"]');
    await page.click('[data-back]');
    const home = await page.waitForSelector('.dap-see-all[href="#/producers"]', { timeout: 5_000 }).then(() => true, () => false);
    // a section card's badge opens its module directly
    await page.click('.dap-section-card a.badge[href="#/producers/saw"]');
    const direct = await page.waitForSelector('#producers-saw[data-ready]', { timeout: 10_000 }).then(() => true, () => false);
    checks.push(expect('a section badge opens its module', direct, await page.evaluate(() => location.hash)));
    checks.push(expect('the browser goes sections, a section, a module and back, one card at a time', sections === 7 && modules >= 6 && cardsShown === 1 && home, `sections ${sections}, producers ${modules}, cards shown ${cardsShown}, back home ${home}`));
  }
  // Leaving a card drops its pending start (review finding 2026-12-06: a start that finished after the visitor left
  // played for a card no longer shown). A microphone take is the start that stays pending longest, 5 s.
  if (!only || only.includes('analysis/fft')) {
    await open('analysis/fft');
    await page.selectOption('#analysis-fft [data-card-input]', 'mic');
    await page.click('#analysis-fft [data-action="offline"]');
    await page.waitForTimeout(500);
    await page.click('[data-back]');
    await page.waitForTimeout(7_000);
    const left = (await state()).session;
    checks.push(expect('a microphone take pending when its card closes does not play', left === null, String(left)));
  }
  checks.push(expect('every card with an input draws it on its before screen, and the stereo imager its stereo field, live and offline', blankViews.length === 0, blankViews.join(', ') || `${await page.$$eval('[data-before]', (b) => b.length)} cards`));
  if (!only || only.includes('analysis/chords')) {
    await open('analysis/chords');
    await page.selectOption('#analysis-chords [data-card-input]', 'keys');
    await exercise('analysis/chords', 'offline');
    const pills = await page.$$eval('#analysis-chords [data-result] .dap-pills .badge', (b) => b.map((x) => x.textContent));
    // the card's defaults (requested 2026-12-07): fusion, simple chords
    const defaults = await page.evaluate(() => [document.querySelector<HTMLSelectElement>('#analysis-chords [data-option="engine"]')!.value, document.querySelector<HTMLInputElement>('#analysis-chords [data-option="simple"]')!.checked]);
    checks.push(expect('chords of keys.wav with fusion and simple chords', JSON.stringify(pills.slice(0, 4)) === JSON.stringify(['C:maj', 'A:min', 'F:maj', 'G:maj']) && defaults[0] === 'fusion' && defaults[1] === true, `${JSON.stringify(pills)} ${JSON.stringify(defaults)}`));
    // live, a bar shows how much of the window it ranks next has been heard (requested 2026-12-07)
    await exercise('analysis/chords', 'live');
    const heard = await page.$eval('#analysis-chords [data-result] progress[data-progress]', (p) => (p as HTMLProgressElement).value).catch(() => -1);
    await stopAll();
    checks.push(expect('the chords card shows its detection progress live', heard > 0, `heard ${heard} s of the window`));
  }
  if (!only || only.includes('analysis/sung_notes')) {
    await open('analysis/sung_notes');
    await page.selectOption('#analysis-sung_notes [data-card-input]', 'voice');
    await exercise('analysis/sung_notes', 'offline');
    const text = await result('analysis/sung_notes');
    checks.push(expect('sung notes of voice.wav', text.includes('9 notes: E4 G4 A4 G4 E4 D4 C4 D4 E4'), text));
  }
  if (!only || only.includes('analysis/tapping')) {
    await open('analysis/tapping');
    await page.selectOption('#analysis-tapping [data-card-input]', 'groove');
    await exercise('analysis/tapping', 'offline');
    const text = await result('analysis/tapping');
    checks.push(expect('taps of groove.wav', /^\d+ taps/.test(text) && Number(text.split(' ')[0]) >= 16, text));
  }
  if (!only || only.includes('analysis/yin')) {
    await open('analysis/yin');
    await page.selectOption('#analysis-yin [data-card-input]', 'voice');
    await exercise('analysis/yin', 'live');
    await page.waitForTimeout(1500);
    const label = (await page.textContent('#analysis-yin [data-tacho="tuner"] .tacho-label')) ?? '';
    checks.push(expect('YIN tuner on voice.wav', /^[A-G]/.test(label.trim()), label));
  }
  // The key and tempo cards start on their own recordings (site/catalog.ts CARD_INPUTS): keys.wav is C Am F G, which
  // tests/analysis/key_detect.test.ts reads as C major (8B); groove.wav is 100 BPM (scripts/docs-audio.ts).
  if (!only || only.includes('analysis/key_detect')) {
    await open('analysis/key_detect');
    await exercise('analysis/key_detect', 'offline');
    const best = await page.$eval('#analysis-key_detect [data-result] [data-key]', (e) => `${e.getAttribute('data-key')} ${e.getAttribute('data-camelot')}`).catch(() => '');
    checks.push(expect('key of keys.wav', best === 'C major 8B', best));
  }
  if (!only || only.includes('analysis/tempo_detect')) {
    await open('analysis/tempo_detect');
    await exercise('analysis/tempo_detect', 'offline');
    const bpm = await page.$eval('#analysis-tempo_detect [data-result] [data-bpm]', (e) => e.getAttribute('data-bpm') ?? '').catch(() => '');
    checks.push(expect('tempo of groove.wav', Math.abs(Number(bpm) - 100) <= 1, bpm));
  }
  // Live, both tool cards show their estimate while the recording plays (review of 2026-12-05: the generic live run
  // ends after 600 ms, before either card has a result). The key reads C major once a few segments are in; the tempo
  // card estimates from 2 s of audio on and settles within 1 BPM of 100.
  for (const [path, selector, attribute, good] of [
    ['analysis/key_detect', '[data-key]', 'data-key', (v: string) => v === 'C major'],
    ['analysis/tempo_detect', '[data-bpm]', 'data-bpm', (v: string) => Math.abs(Number(v) - 100) <= 1],
  ] as const) {
    if (only && !only.includes(path)) continue;
    await exercise(path, 'live');
    const id = `#${path.replace('/', '-')} [data-result] ${selector}`;
    // Poll the card's result for up to 15 s.
    let value = '';
    for (const until = Date.now() + 15_000; Date.now() < until && !good(value); await page.waitForTimeout(250))
      value = await page.$eval(id, (e, a) => e.getAttribute(a) ?? '', attribute).catch(() => '');
    checks.push(expect(`live ${path} reads the ${path.endsWith('key_detect') ? 'key of keys.wav' : 'tempo of groove.wav'}`, good(value), value));
    await stopAll();
  }
  // The analyzers take the microphone: live from the stream, and Render records a take first (requested 2026-12-05).
  if (!only || only.includes('analysis/fft')) {
    await open('analysis/fft');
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
    await stopAll(); // the fft card is rebuilt with its default input when it opens again
  }
  // The gate audibly closes at its preset on its own input, the plucks: the user found no setting with an effect on the
  // dense page recordings (2026-12-05). Share of sounding 20 ms blocks the render takes down by 20 dB or more.
  if (!only || only.includes('effects/gate')) {
    await open('effects/gate');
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
  // The sidechain compressor ducks the keys on the groove's hits (its card's input and key, site/catalog.ts): with match
  // loudness off the download is the module's own output, whose gain per 10 ms block against the keys swings by more
  // than 10 dB and reaches below -10 dB. The preset measured -20.4, -14.5 and -0.4 dB at the 5th, 50th and 95th
  // percentile on these recordings (the dynamics unit's handoff, 2026-12-05).
  if (!only || only.includes('effects/sidechain_compressor')) {
    await open('effects/sidechain_compressor');
    await exercise('effects/sidechain_compressor', 'offline');
    await page.click('#effects-sidechain_compressor label[for$="-match"]');
    const gains = await page.evaluate(async () => {
      const wav = async (url: string, float: boolean) => {
        const v = new DataView(await (await fetch(url)).arrayBuffer()), n = (v.byteLength - 44) / (float ? 8 : 4);
        return Float32Array.from({ length: n }, (_, i) => (float ? v.getFloat32(44 + 8 * i, true) : v.getInt16(44 + 4 * i, true) / 32768));
      };
      const x = await wav('./audio/keys.wav', false), y = await wav(document.querySelector<HTMLAnchorElement>('#effects-sidechain_compressor [data-action="download"]')!.href, true);
      const db: number[] = [];
      for (let a = 0; a + 480 <= x.length; a += 480) {
        let ei = 0, eo = 0;
        for (let i = a; i < a + 480; i++) { ei += x[i]! ** 2; eo += y[i]! ** 2; }
        if (ei > 480e-6) db.push(10 * Math.log10((eo + 1e-20) / ei));
      }
      db.sort((p, q) => p - q);
      return [0.05, 0.5, 0.95].map((q) => db[Math.floor(q * (db.length - 1))]!);
    });
    await page.click('#effects-sidechain_compressor label[for$="-match"]');
    checks.push(expect('the sidechain compressor ducks the keys on the groove', gains[0]! < -10 && gains[2]! - gains[0]! > 10, gains.map((v) => v.toFixed(1)).join(' ')));
  }
  // A delay line's card plays the dry input beside the delayed one, so the echo is heard (requested 2026-12-05).
  if (!only || only.includes('effects/delay_line')) {
    // at a 1.5 s delay the delayed signal alone is silent for its first 1.2 s; the dry input beside it is not
    await open('effects/delay_line');
    await page.evaluate(() => {
      const time = document.querySelector<HTMLInputElement>('#effects-delay_line [data-param="time"]')!;
      time.value = '1.5';
      time.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await stopAll();
    await page.click('#effects-delay_line [data-action="offline"]');
    await page.waitForFunction(() => (window as unknown as { __docs: { session: string | null } }).__docs.session === 'effects/delay_line:offline', null, { timeout: 20_000 });
    const early = await page.evaluate(async () => {
      const { samples } = await (window as unknown as { __docs: { record(s: number): Promise<{ samples: number[] }> } }).__docs.record(1.2);
      return samples.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    });
    await stopAll();
    checks.push(expect('the delay line plays dry plus delayed', early > 1e-3, `peak of the first 1.2 s at a 1.5 s delay: ${early.toFixed(4)}`));
  }
  // A single-choice group keeps the button just clicked pressed: the toggle group's own handler had unpressed it, so a
  // picked crossover band played Both (found 2026-12-07).
  {
    const picked: string[] = [];
    for (const [path, group] of [['filters/linkwitz_riley_filter', '[data-band-picker]'], ['effects/equalizer', '[data-band-select]'], ['utilities/loudness_match', '[data-ab]']] as const) {
      if (only && !only.includes(path)) continue;
      await open(path);
      const buttons = `#${path.replace('/', '-')} ${group} .toggle`;
      const target = await page.$$eval(buttons, (bs) => bs.findIndex((b) => b.getAttribute('aria-pressed') !== 'true'));
      await page.locator(buttons).nth(target).click();
      const pressed = await page.$$eval(buttons, (bs) => bs.map((b, k) => (b.getAttribute('aria-pressed') === 'true' ? k : -1)).filter((k) => k >= 0));
      picked.push(`${path}: clicked ${target}, pressed [${pressed.join(', ')}]`);
    }
    checks.push(expect('a single-choice group keeps the clicked button pressed, and only it', picked.every((t) => /clicked (\d+), pressed \[\1\]$/.test(t)), picked.join('; ')));
  }
  // loudness_match runs after a compressor with the dry input as its reference: the matched render is within 1 LU of
  // the dry input while the compressed one is not (requested 2026-12-05).
  if (!only || only.includes('utilities/loudness_match')) {
    await open('utilities/loudness_match');
    await page.selectOption('#utilities-loudness_match [data-card-input]', 'keys');
    await exercise('utilities/loudness_match', 'offline');
    const text = await result('utilities/loudness_match');
    const [dryL, procL, matchL] = [...text.matchAll(/(-?\d+\.\d) LUFS/g)].map((m) => Number(m[1]));
    checks.push(expect('loudness_match brings the compressed input back to the dry loudness', Math.abs(matchL! - dryL!) <= 1 && Math.abs(procL! - dryL!) > 1, text));
  }
  // Every module card has an on/off switch that never clicks, a loudness match, and the bar shows the live chain's
  // delay (requested 2026-12-05). The click measure: the largest second difference of the output within 0.11 s of a
  // switch over the largest in the 0.2 s before and after. On brown noise, which has no onsets of its own, a probe gave
  // at most 0.98 for the crossfade and up to 12.75 for a hard switch at the same moments (2026-12-05); on the keys
  // recording a chord onset near a switch alone reached 10.7, so the measure runs on the noise card.
  if (!only || only.includes('producers/noise')) {
    await open('producers/noise');
    await stopAll();
    await page.selectOption('#producers-noise [data-param="color"]', '2');
    await exercise('producers/noise', 'live');
    await page.waitForTimeout(1_000);
    const recording = page.evaluate(() => (window as unknown as { __docs: { record(s: number): Promise<{ samples: number[]; switches: number[] }> } }).__docs.record(5));
    for (const wait of [700, 830, 910, 770, 850]) { await page.waitForTimeout(wait); await page.click('#producers-noise label[for$="-power"]'); }
    const { samples, switches } = await recording;
    const d2 = (i: number) => Math.abs(samples[i]! - 2 * samples[i - 1]! + samples[i - 2]!);
    const most = (a: number, b: number) => { let m = 0; for (let i = Math.max(2, a); i < Math.min(samples.length, b); i++) m = Math.max(m, d2(i)); return m; };
    const ratios = switches.map((f) => most(f - 1024, f + 4096) / Math.max(1e-9, most(f - 10624, f - 1024), most(f + 4096, f + 13696)));
    checks.push(expect('switching a live module off and on does not click', switches.length === 5 && ratios.every((r) => r <= 1.5) && Math.max(...samples.map(Math.abs)) > 1e-3, ratios.map((r) => r.toFixed(2)).join(' ')));
    await page.click('#producers-noise label[for$="-power"]');
    await page.selectOption('#producers-noise [data-param="color"]', '0');
    await stopAll();
  }
  // The interactive views (plans/2026-12-05_22-48_card-ux.md, M2): a handle moved by the keyboard moves its knob, the
  // parametric EQ shows the moved band's controls and draws its own measured response under the handles.
  if (!only || only.includes('effects/parametric_eq')) {
    await open('effects/parametric_eq');
    const card = '#effects-parametric_eq', knob = `${card} [data-param="b3Frequency"]`;
    await page.locator(card).scrollIntoViewIfNeeded();
    const drawn = await page.waitForSelector(`${card} .dap-response`, { state: 'attached', timeout: 10_000 }).then(() => true, () => false);
    const before = Number(await page.inputValue(knob));
    await page.focus(`${card} .envelope-handle[data-handle="b3"]`);
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(200);
    const after = Number(await page.inputValue(knob)), shown = await page.isVisible(`${card} fieldset[data-group="Band 3"]`);
    checks.push(expect('the parametric EQ draws its measured response; a band handle moves its knob a semitone and shows its band', drawn && Math.abs(after / before - 2 ** (1 / 12)) < 0.01 && shown, `drawn ${drawn} ${before} -> ${after} Hz, band 3 shown ${shown}`));
  }
  // The site's own views (plans/2026-12-05_22-48_card-ux.md, M3): each draws, and each control moves its knob.
  const viewCheck = async (path: string, what: string, run: (card: string) => Promise<[boolean, string]>) => {
    if (only && !only.includes(path)) return;
    await open(path);
    const card = `#${path.replace('/', '-')}`;
    await page.locator(card).scrollIntoViewIfNeeded();
    const [ok, got] = await run(card);
    checks.push(expect(what, ok, got));
  };
  const drawn = (selector: string) => page.waitForFunction((s) => !!document.querySelector(s)?.getAttribute('d'), selector, { timeout: 10_000 }).then(() => true, () => false);
  const knob = (card: string, name: string) => page.inputValue(`${card} [data-param="${name}"]`).then(Number);
  await viewCheck('effects/clipper', 'the clipper draws its transfer curve', async (card) => [await drawn(`${card} .dap-transfer-curve`), 'curve']);
  /** The text of `selector` once it starts with `prefix` (a line a view fills after measuring), or what it holds after 10 s. */
  const filled = (selector: string, prefix: string) => page.waitForFunction(([s, p]) => document.querySelector(s!)?.textContent?.startsWith(p!) ?? false, [selector, prefix], { timeout: 10_000 }).then(() => true, () => false).then(async (ok) => [ok, String(await page.textContent(selector))] as [boolean, string]);
  await viewCheck('effects/adaa_saturate', 'the saturator shows the harmonics it adds, odd ones only at its tanh default (plans/01 A7)', async (card) => {
    const [ok, text] = await filled(`${card} [data-harmonics]`, 'A 1 kHz sine');
    return [ok && /H2 –, H3 -\d+\.\d dB, H4 –/.test(text), text];
  });
  await viewCheck('effects/exciter', 'the exciter shows the harmonics it adds to a 3 kHz sine (plans/01 A7)', async (card) => [...(await filled(`${card} [data-harmonics]`, 'A 3 kHz sine'))] as [boolean, string]);
  await viewCheck('producers/noise', 'a noise preset sets its parameters, and the reading follows: mono wash at -30 dBFS, correlation 1 (plans/01 A7)', async (card) => {
    await page.click(`${card} [data-preset="mono wash"]`);
    const [ok, text] = await filled(`${card} [data-noise-reading]`, 'RMS -30.0 and -30.0 dBFS');
    return [ok && text.endsWith('correlation 1.00') && (await knob(card, 'level')) === -30, text];
  });
  await viewCheck('effects/multiband_compressor', 'each band\'s caption gives its attack and release in ms (plans/01 A5)', async (card) => {
    const text = await page.textContent(`${card} figure [data-times-text]`);
    return [text === 'attack 2.8 ms, release 40 ms', String(text)];
  });
  await viewCheck('effects/multiband_compressor', 'each compressor band draws its whole static curve', async () => {
    const all = await Promise.all(['low', 'band', 'high'].map((b) => drawn(`#env-effects-multiband_compressor-${b} .dap-response`)));
    return [all.every(Boolean), String(all)];
  });
  // Requested 2026-12-06: the bands one per row, High, Mid, Low from the top, then Global and Crossovers in one row.
  await viewCheck('effects/multiband_compressor', 'the compressor groups stack High, Mid, Low, then Global beside Crossovers', async (card) => {
    const tops = await page.$$eval(`${card} fieldset[data-group]`, (fs) => fs.map((f) => [(f as HTMLElement).dataset.group!, Math.round(f.getBoundingClientRect().top)] as const));
    const top = Object.fromEntries(tops);
    const ok = top.High! < top.Mid! && top.Mid! < top.Low! && top.Low! < top.Global! && top.Global === top.Crossovers;
    return [ok, tops.map(([g, t]) => `${g} ${t}`).join(', ')];
  });
  // Requested 2026-12-06: the equalizer and the dynamic EQ edit one group at a time behind tabs, as parametric_eq does.
  await viewCheck('effects/equalizer', 'the equalizer shows one band behind its tabs; the High tab shows High', async (card) => {
    await page.click(`${card} [data-band-select] .toggle[value="High"]`);
    const shown = await page.$$eval(`${card} fieldset[data-group]`, (fs) => fs.filter((f) => !(f as HTMLElement).hidden).map((f) => (f as HTMLElement).dataset.group));
    return [shown.join() === 'High', shown.join()];
  });
  // Requested 2026-12-06: the dynamic EQ's dynamic curve has its own handle, which sets the range.
  await viewCheck('effects/dynamic_eq', 'the dynamic EQ\'s dynamic handle moves its range and shows the Dynamics tab', async (card) => {
    const before = await knob(card, 'range');
    await page.focus(`${card} .envelope-handle[data-handle="dyn"]`);
    await page.keyboard.press('ArrowUp');
    await page.waitForTimeout(200);
    const after = await knob(card, 'range'), shown = await page.$$eval(`${card} fieldset[data-group]`, (fs) => fs.filter((f) => !(f as HTMLElement).hidden).map((f) => (f as HTMLElement).dataset.group));
    return [after > before && shown.join() === 'Dynamics', `${before} -> ${after} dB, shown ${shown.join()}`];
  });
  await viewCheck('modulators/step_gate', 'a step of the grid toggles its knob with Enter', async (card) => {
    const before = await knob(card, 'step2');
    await page.focus(`${card} .dap-step[data-step="2"]`);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(100);
    const after = await knob(card, 'step2');
    return [after === (before > 0 ? 0 : 1), `${before} -> ${after}`];
  });
  // The curve editor (plans/01 A2): the arrows move the selected point and select the custom shape, a pointer drags a
  // point, and Ctrl+Z undoes the drag; the point list shows every value.
  await viewCheck('effects/volume_shaper', 'the curve editor moves a point with the arrows and the pointer, selects the custom shape, and undoes the drag', async (card) => {
    const field = (row: number, name: string) => page.inputValue(`${card} [data-curve-points] tbody tr:nth-child(${row}) [data-curve-field="${name}"]`).then(Number);
    const graph = `${card} [data-curve-graph]`, y1 = await field(1, 'y'), y2 = await field(2, 'y'), x2 = await field(2, 'x');
    await page.focus(graph);
    await page.keyboard.press('ArrowUp');
    await page.waitForTimeout(100);
    const raised = await field(1, 'y'), custom = await knob(card, 'shape');
    const box = (await page.locator(graph).boundingBox())!, px = box.x + x2 * box.width, py = box.y + (1 - y2) * box.height;
    await page.mouse.move(px, py);
    await page.mouse.down();
    await page.mouse.move(px, py + box.height * 0.25, { steps: 5 });
    await page.mouse.up();
    await page.waitForTimeout(100);
    const dragged = await field(2, 'y');
    await page.focus(graph);
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(100);
    const undone = await field(2, 'y');
    return [Math.abs(raised - y1 - 0.05) < 1e-6 && custom === 5 && dragged < y2 - 0.15 && undone === y2, JSON.stringify({ y1, raised, custom, y2, dragged, undone })];
  });
  // While the card plays live, the curve editor's cursor follows the cycle and its input's level shows behind the curve;
  // stopping removes the cursor (plans/01 A2, Editor).
  if (!only || only.includes('effects/volume_shaper')) {
    await exercise('effects/volume_shaper', 'live');
    const graph = '#effects-volume_shaper [data-curve-graph]', at = () => page.getAttribute(graph, 'data-cursor');
    const first = await at();
    await page.waitForTimeout(250);
    const second = await at(), ghost = await page.getAttribute(graph, 'data-ghost');
    await stopAll();
    const stopped = await at();
    checks.push(expect('the volume shaper\'s curve editor follows live playback with a cursor, shows its input\'s ghost, and drops the cursor on stop',
      first !== null && second !== null && first !== second && ghost === '128' && stopped === null, JSON.stringify({ first, second, ghost, stopped })));
  }
  await viewCheck('modulators/synth_lfo', 'the LFO\'s curve editor selects its custom shape on an edit', async (card) => {
    await page.focus(`${card} [data-curve-graph]`);
    await page.keyboard.press(']');
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(100);
    const shape = await knob(card, 'shape'), y = await page.inputValue(`${card} [data-curve-points] tbody tr:nth-child(2) [data-curve-field="y"]`).then(Number);
    return [shape === 6 && Math.abs(y - 0.95) < 1e-6, JSON.stringify({ shape, y })];
  });
  await viewCheck('filters/formant_filter', 'the vowel pad moves x with the arrows', async (card) => {
    const before = await knob(card, 'x');
    await page.focus(`${card} .dap-xy-dot`);
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(100);
    const after = await knob(card, 'x');
    return [Math.abs(after - before - 0.02) < 1e-6, `${before} -> ${after}`];
  });
  // Requested 2026-12-06: tape_stop draws its speed curve, transient_shaper a hit before and after.
  for (const [path, what] of [['modulators/synth_lfo', "the LFO's shape preview draws"], ['effects/tape_stop', "tape_stop's speed curve draws"], ['effects/transient_shaper', "transient_shaper's hit draws"]] as const)
  await viewCheck(path, what, async (card) => {
    const ok = await page.waitForFunction((s) => {
      const c = document.querySelector<HTMLCanvasElement>(s);
      if (!c || !c.width) return false;
      const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
      for (let i = 3; i < d.length; i += 4) if (d[i]) return true;
      return false;
    }, `${card} canvas[data-shape]`, { timeout: 10_000 }).then(() => true, () => false);
    return [ok, 'pixels'];
  });
  // Requested 2026-12-06: the crossover's band picker changes what a render plays (it re-renders with the band).
  if (!only || only.includes('filters/linkwitz_riley_filter')) {
    await open('filters/linkwitz_riley_filter');
    const card = '#filters-linkwitz_riley_filter';
    await exercise('filters/linkwitz_riley_filter', 'offline');
    const before = await page.getAttribute(`${card} [data-action="download"]`, 'href');
    await page.click(`${card} [data-band-picker] .toggle[value="high"]`);
    const rendered = await page.waitForFunction(([s, h]) => document.querySelector(`${s} [data-action="download"]`)?.getAttribute('href') !== h, [card, before], { timeout: 10_000 }).then(() => true, () => false);
    checks.push(expect('the crossover renders again with the band picked', rendered, `${before} ->`));
    await stopAll();
  }
  // The distortion card's filter (requested 2026-12-06) has the same view and handle as the Vital filters.
  for (const [path, what] of [['filters/ladder_filter', 'a Vital filter'], ['effects/distortion', 'the distortion\'s filter']] as const) {
    if (only && !only.includes(path)) continue;
    await open(path);
    const card = `#${path.replace('/', '-')}`, knob = `${card} [data-param="cutoff"]`;
    await page.locator(card).scrollIntoViewIfNeeded();
    const drawn = await page.waitForSelector(`${card} .dap-response`, { state: 'attached', timeout: 10_000 }).then(() => true, () => false);
    const before = Number(await page.inputValue(knob));
    await page.focus(`${card} .envelope-handle[data-handle="f"]`);
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(200);
    const after = Number(await page.inputValue(knob));
    checks.push(expect(`${what} draws its measured response and its handle moves the cutoff a semitone`, drawn && Math.abs(after / before - 2 ** (1 / 12)) < 0.01, `drawn ${drawn} ${before} -> ${after} Hz`));
  }
  if (!only || only.includes('effects/sidechain_compressor')) {
    await open('effects/sidechain_compressor');
    const card = '#effects-sidechain_compressor', knob = `${card} [data-param="threshold"]`;
    await page.locator(card).scrollIntoViewIfNeeded();
    const before = Number(await page.inputValue(knob));
    await page.focus(`${card} .envelope-handle[data-handle="threshold"]`);
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(200);
    const after = Number(await page.inputValue(knob));
    checks.push(expect('the sidechain compressor\'s threshold handle moves its knob', after > before, `${before} -> ${after} dB`));
  }
  // The resampler card plays its conversion at the page's rate (reported 2026-12-05: aliasing and crackle). A buffer at
  // the target rate would be converted up by the browser's own interpolation, which lets images through, and live
  // chunks played as separate buffers would step at every edge. Measure: of 2 s of the output at 11.025 kHz (Nyquist
  // frequency 5.5 kHz), the power above 6.5 kHz over the total.
  if (!only || only.includes('utilities/resampler')) {
    await open('utilities/resampler');
    await page.selectOption('#utilities-resampler [data-card-input]', 'keys');
    await page.selectOption('#utilities-resampler [data-option="rate"]', '11025');
    for (const mode of ['offline', 'live'] as const) {
      await exercise('utilities/resampler', mode);
      await page.waitForTimeout(1_000);
      const { samples } = await page.evaluate(() => (window as unknown as { __docs: { record(s: number): Promise<{ samples: number[] }> } }).__docs.record(2));
      const high = powerAbove(samples, 6500);
      checks.push(expect(`the resampler card plays nothing above the target rate's Nyquist frequency (${mode})`, high < -60, `${high.toFixed(1)} dB`));
    }
    await stopAll();
  }
  // One tempo for the page (plans/2026-12-06_17-57_sound-controls-speed.md, P4c): the step gate opens at the page's
  // 100 BPM, the bottom bar's Tempo moves it, the stutter opened next has the new tempo, and tape_stop's beat picker
  // sets its stop time to that many beats and follows the tempo.
  if (!only || ['modulators/step_gate', 'effects/stutter', 'effects/tape_stop'].every((c) => only.includes(c))) {
    const knobValue = (sel: string) => page.inputValue(sel).then(Number);
    // the knob's own event, as a turn of the bottom bar's Tempo knob sends it
    const setTempo = (v: number) => page.evaluate((x) => document.querySelector('#dap-tempo')!.closest('.knob')!.dispatchEvent(new CustomEvent('knob-change', { detail: { value: x, committed: true } })), v);
    await open('modulators/step_gate');
    const first = await knobValue('#modulators-step_gate [data-param="bpm"]');
    await setTempo(140);
    const moved = await knobValue('#modulators-step_gate [data-param="bpm"]');
    await open('effects/stutter');
    const stutter = await knobValue('#effects-stutter [data-param="bpm"]');
    await open('effects/tape_stop');
    await page.selectOption('#effects-tape_stop [data-beats="stopTime"]', '1');
    const oneBeat = await knobValue('#effects-tape_stop [data-param="stopTime"]');
    await setTempo(120);
    const followed = await knobValue('#effects-tape_stop [data-param="stopTime"]');
    // the bottom bar shows the tempo as a value (requested 2026-12-07)
    const shown = (await page.textContent('output[for="dap-tempo"]'))?.trim();
    await setTempo(100);
    checks.push(expect('the cards follow the page\'s tempo, a beat picker converts at it, and the bar shows it', first === 100 && moved === 140 && stutter === 140 && Math.abs(oneBeat - 60 / 140) < 1e-3 && Math.abs(followed - 0.5) < 1e-3 && shown === '120 BPM',
      JSON.stringify({ first, moved, stutter, oneBeat, followed, shown })));
  }
  // The stereo imager's mid and side outputs sound different (reported 2026-12-06: on the keys they played 1.4 dB apart
  // with the match on). The card plays the song (the voice in the center over the keys), and match loudness pauses
  // while a solo mode is selected. Measure: the level of 2 s of each output, live, with the match switched on.
  if (!only || only.includes('effects/stereo_imager')) {
    await open('effects/stereo_imager');
    const card = '#effects-stereo_imager';
    const level: Record<string, number> = {};
    const paused: Record<string, boolean> = {};
    for (const [value, name] of [['1', 'mid'], ['2', 'side']] as const) {
      await page.selectOption(`${card} [data-param="output"]`, value);
      await exercise('effects/stereo_imager', 'live');
      await page.waitForTimeout(1_000);
      const { samples } = await page.evaluate(() => (window as unknown as { __docs: { record(s: number): Promise<{ samples: number[] }> } }).__docs.record(2));
      level[name] = 10 * Math.log10(samples.reduce((e, v) => e + v * v, 0) / samples.length);
      paused[name] = !!(await page.$(`${card} .dap-switch[data-paused]`));
    }
    await page.selectOption(`${card} [data-param="output"]`, '0');
    const resumed = !(await page.$(`${card} .dap-switch[data-paused]`));
    await stopAll();
    checks.push(expect('the imager card plays the song and its mid and side outputs at least 6 dB apart with match loudness on',
      (await page.inputValue(`${card} [data-card-input]`)) === 'song' && level.mid! - level.side! >= 6, `mid ${level.mid!.toFixed(1)} dB, side ${level.side!.toFixed(1)} dB`));
    checks.push(expect('match loudness pauses while the imager plays mid or side, and resumes on stereo', paused.mid! && paused.side! && resumed, JSON.stringify({ ...paused, resumed })));
  }
  if (!only || only.includes('effects/multiband_compressor')) {
    await open('effects/multiband_compressor');
    await page.selectOption('#effects-multiband_compressor [data-card-input]', 'keys');
    // Live: the bar reads the chain's delay, and off plays the input.
    await exercise('effects/multiband_compressor', 'live');
    await page.waitForTimeout(1_000);
    const delay = (await page.getAttribute('#dap-share', 'data-delay')) ?? '';
    checks.push(expect('the bar keeps the live chain\'s delay', /^\d+\.\d ms$/.test(delay) && parseFloat(delay) > 0 && parseFloat(delay) < 100, delay));
    // PEAK SHARE (requested 2026-12-07): the worst BUFFER of the module's processing, a whole time and a percentage
    // with two decimals; only full BUFFERs count. The audio thread counts whole milliseconds: the full 2048 ms BUFFERs
    // of 5 s cover 5 s of audio, at this module's ~0.2% about 10 ticks, so none (e^-10) is not a flake to expect
    await page.selectOption('#dap-buffer', '2048');
    await page.waitForTimeout(5_000);
    const share = (await page.textContent('#dap-share span')) ?? '';
    const pct = Number(/\((\d+\.\d\d)%\)$/.exec(share)?.[1]);
    checks.push(expect('the bar shows the worst share of the buffer', /^\d+ (ms|µs|ns) \(\d+\.\d\d%\)$/.test(share) && pct > 0 && pct < 100, share));
    await page.click('#effects-multiband_compressor label[for$="-power"]');
    await page.evaluate(() => { (window as unknown as { __docs: { peak: number } }).__docs.peak = 0; });
    await page.waitForTimeout(500);
    checks.push(expect('a live module switched off plays its input', (await state()).peak > 1e-3, String((await state()).peak)));
    await page.click('#effects-multiband_compressor label[for$="-power"]');
    // Render: off offers the input itself, on the render; match loudness brings the render to the input's loudness.
    await exercise('effects/multiband_compressor', 'offline');
    const download = () => page.evaluate(async () => {
      const v = new DataView(await (await fetch(document.querySelector<HTMLAnchorElement>('#effects-multiband_compressor [data-action="download"]')!.href)).arrayBuffer());
      return Array.from({ length: 4800 }, (_, i) => v.getFloat32(44 + 8 * (24000 + i), true));
    });
    const keys = await page.evaluate(async () => {
      const v = new DataView(await (await fetch('./audio/keys.wav')).arrayBuffer());
      return Array.from({ length: 4800 }, (_, i) => v.getInt16(44 + 4 * (24000 + i), true) / 32768);
    });
    const differs = (a: number[]) => Math.max(...a.map((x, i) => Math.abs(x - keys[i]!)));
    const rendered = differs(await download());
    await page.click('#effects-multiband_compressor label[for$="-power"]');
    const bypassed = differs(await download());
    await page.click('#effects-multiband_compressor label[for$="-power"]');
    checks.push(expect('a rendered module switched off plays its input', bypassed < 1e-6 && rendered > 1e-2, `off ${bypassed} on ${rendered}`));
    // Match loudness is on by default (requested 2026-12-05), so this render is the matched one.
    const text = await result('effects/multiband_compressor');
    const [dryL, procL, matchL] = [...text.matchAll(/(-?\d+\.\d) LUFS/g)].map((m) => Number(m[1]));
    checks.push(expect('match loudness plays the compressor at the input\'s loudness', Math.abs(matchL! - dryL!) <= 1 && Math.abs(procL! - dryL!) > 1, text));
    await stopAll();
  }
  // legato_filter drives a synth: legato on lets fewer note-ons through than off, so fewer envelope restarts are heard.
  if (!only || only.includes('utilities/legato_filter')) {
    await open('utilities/legato_filter');
    await exercise('utilities/legato_filter', 'offline');
    const off = await result('utilities/legato_filter');
    await page.click('#utilities-legato_filter [data-param="legato"]');
    const changed = await page.waitForFunction((before) => document.querySelector('#utilities-legato_filter [data-result]')?.textContent !== before, off, { timeout: 10_000 }).then(() => true, () => false);
    const on = await result('utilities/legato_filter');
    const out = (t: string) => Number(/(\d+) out/.exec(t)?.[1] ?? NaN);
    checks.push(expect('legato on lets fewer note-ons through', changed && out(on) < out(off), `${off} | ${on}`));
    await page.click('#utilities-legato_filter [data-param="legato"]');
  }
  // Every distortion type has its own knob and renders through the distortion section around the module (requested 2026-12-05).
  if (!only || only.includes('effects/distortion')) {
    await open('effects/distortion');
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
    await open('filters/upsampler');
    await exercise('filters/upsampler', 'offline');
    const text = await result('filters/upsampler');
    checks.push(expect('the upsampler card compares plain and oversampled distortion', text.includes('oversampled ×4'), text));
  }
  // noise knows six colors (requested 2026-12-05); velvet's density knob shows only while velvet is selected.
  if (!only || only.includes('producers/noise')) {
    await open('producers/noise');
    const density = '#producers-noise [data-when]';
    const hiddenFirst = !(await page.isVisible(density));
    await page.selectOption('#producers-noise [data-param="color"]', '5');
    const shownForVelvet = await page.isVisible(density);
    const run = await exercise('producers/noise', 'offline');
    checks.push(expect('velvet noise shows its density and sounds', hiddenFirst && shownForVelvet && run.ok, `${hiddenFirst} ${shownForVelvet} ${run.status}`));
    await page.selectOption('#producers-noise [data-param="color"]', '0');
  }
  // A new input restarts a live run on it instead of stopping it (a review finding, 2026-12-05); since 2026-12-06 every
  // card picks its own input.
  if (!only || only.includes('effects/chorus')) {
    await open('effects/chorus');
    await page.selectOption('#effects-chorus [data-card-input]', 'keys');
    await exercise('effects/chorus', 'live');
    await page.selectOption('#effects-chorus [data-card-input]', 'voice');
    // The old run stays the session until the new one starts, so wait for the new run's status line; the card writes it
    // just before the new session begins, so wait for that too.
    const restarted = await page.waitForFunction(() => document.querySelector('#effects-chorus [data-status]')?.textContent?.endsWith('input: voice')
      && (window as unknown as { __docs: { session: string | null } }).__docs.session === 'effects/chorus:live', null, { timeout: 15_000 }).then(() => true, () => false);
    const session = (await state()).session ?? '';
    const status = (await page.textContent('#effects-chorus [data-status]')) ?? '';
    checks.push(expect('a new input restarts a live run', restarted && session === 'effects/chorus:live', `${session} ${status}`));
  }
  // The hero's rig (requested 2026-12-08, plans/2026-12-08_21-49_hero-rig-workflow.md P2): the default rig, its input
  // and output (moved, never deleted: requested 2026-12-09), Play on a recording, mute, a module's window, a module off, and edits while it plays. Each
  // check reads the master's loudest sample since a reset (__docs.peak).
  if (!only || only.includes('rig')) {
    await stopAll();
    await page.evaluate(() => { location.hash = '#/'; });
    type Rig = { element: HTMLElement; doc(): { nodes: { id: string; type: string; locked?: boolean }[]; edges: unknown[] }; delays(): Record<string, number | null> | null };
    const rig = () => page.evaluate(() => { const r = (window as unknown as { __rig: Rig }).__rig; return { doc: r.doc(), delays: r.delays() }; });
    const W = (code: string) => page.evaluate(code);
    const listen = async (ms: number) => { await page.evaluate(() => { (window as unknown as { __docs: { peak: number } }).__docs.peak = 0; }); await page.waitForTimeout(ms); return (await state()).peak; };
    // Play through the DOM: the module windows the checks open may lie over the rig's bar, as a visitor's may
    const play = () => page.$eval('[data-rig-play]', (b) => (b as HTMLElement).click());
    // the zoom buttons sit at the canvas's bottom right and zoom in and out (requested 2026-12-09)
    const zoom = () => page.evaluate(() => (window as unknown as { df$: { shadcn: { workflow: { camera(el: HTMLElement): { zoom: number } } } }; __rig: Rig }).df$.shadcn.workflow.camera((window as unknown as { __rig: Rig }).__rig.element).zoom);
    const z0 = await zoom();
    await page.click('#dap-rig .workflow-controls [data-workflow-control="zoom-in"]');
    const z1 = await zoom();
    await page.click('#dap-rig .workflow-controls [data-workflow-control="zoom-out"]');
    const z2 = await zoom();
    const corner = await page.evaluate(() => { const c = document.querySelector('#dap-rig .workflow-controls')!.getBoundingClientRect(), f = document.querySelector('#dap-rig-flow')!.getBoundingClientRect(); return { right: Math.round(f.right - c.right), bottom: Math.round(f.bottom - c.bottom), left: Math.round(c.left - f.left) }; });
    checks.push(expect('the zoom buttons at the canvas\'s bottom right zoom in and out', Math.abs(z1 / z0 - 1.25) < 0.01 && Math.abs(z2 - z0) < 0.01 && corner.right < 24 && corner.bottom < 24 && corner.left > 200, JSON.stringify({ z0, z1, z2, corner })));
    // The canvas's gestures (requested 2026-12-09): full screen lays the editor over the page and back; a right click
    // opens defuss-shadcn's context menu: the palette on the canvas (adding where it opened), Details and Delete on a
    // module, the palette on the input (which stays), Delete on a cable; a double click removes a cable and elsewhere fits; a
    // cable pulled off its input into the void is removed. The default rig is loaded again afterwards.
    const saved = await page.evaluate(() => (window as unknown as { __rig: Rig }).__rig.doc());
    const box = (sel: string) => page.evaluate((s) => { const r = document.querySelector(s)!.getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height, vw: document.documentElement.clientWidth, vh: innerHeight }; }, sel);
    const small = await box('#dap-rig');
    await page.click('[data-patch-fullscreen]');
    await page.waitForTimeout(500);
    const big = await box('#dap-rig'), bigFlow = await box('#dap-rig-flow');
    await page.click('[data-patch-fullscreen]');
    await page.waitForTimeout(500);
    const back = await box('#dap-rig');
    checks.push(expect('full screen lays the editor over the whole page and leaves it again', big.left === 0 && big.top === 0 && big.width === big.vw && big.height === big.vh && bigFlow.height > big.vh * 0.7 && Math.abs(back.width - small.width) < 2 && Math.abs(back.height - small.height) < 2,
      JSON.stringify({ small, big, bigFlow: bigFlow.height, back })));
    const ports = (from: string, to: string) => page.evaluate(([a, b]) => {
      const c = (sel: string) => { const r = document.querySelector(`#dap-rig-flow ${sel}`)!.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
      const p = c(a!), q = c(b!);
      return { from: p, to: q, mid: { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 } };
    }, [from, to]);
    const port = (node: string, id: string) => `[data-node-id="${node}"] [data-port-id="${id}"]`;
    const edgesNow = async () => (await rig()).doc.edges.map((e) => `${(e as { source: { node: string } }).source.node}>${(e as { target: { node: string; port: string } }).target.node}.${(e as { target: { port: string } }).target.port}`);
    const menuOpen = () => page.waitForSelector('#dap-rig-menu:popover-open', { timeout: 5_000 }).then(() => true, () => false);
    const menuItems = () => page.$$eval('#dap-rig-menu [data-patch-menu-items]:not([hidden]) .context-menu-item', (b) => b.map((x) => x.textContent?.trim()).join('|'));
    // the palette on the canvas adds where the menu opened
    // an empty place of the default rig: below the saturator, between the MIDI output and the output (world 340, 380)
    const cam = await page.evaluate(() => (window as unknown as { df$: { shadcn: { workflow: { camera(el: HTMLElement): { x: number; y: number; zoom: number } } } }; __rig: Rig }).df$.shadcn.workflow.camera((window as unknown as { __rig: Rig }).__rig.element));
    const flowBox = await box('#dap-rig-flow'), spot = { x: flowBox.left + cam.x + 340 * cam.zoom, y: flowBox.top + cam.y + 380 * cam.zoom };
    await page.mouse.click(spot.x, spot.y, { button: 'right' });
    const paletteOpen = await menuOpen() && await page.isVisible('#dap-rig-menu .dap-patch-menu-add [data-workflow-type="effects/chorus"]');
    await page.click('#dap-rig-menu [data-workflow-type="effects/chorus"]');
    await page.waitForTimeout(300);
    const placed = await page.evaluate(() => { const n = (window as unknown as { __rig: Rig }).__rig.doc().nodes.find((x) => x.type === 'effects/chorus'); const r = n && document.querySelector(`#dap-rig-flow [data-node-id="${n.id}"]`)!.getBoundingClientRect(); return n ? { id: n.id, cx: r!.left + r!.width / 2 } : null; });
    // a module's menu: Details and Delete
    const chorusBox = await box(`#dap-rig-flow [data-node-id="${placed?.id}"]`);
    await page.mouse.click(chorusBox.left + chorusBox.width / 2, chorusBox.top + 12, { button: 'right' });
    await menuOpen();
    const moduleItems = await menuItems();
    await page.click('#dap-rig-menu .context-menu-item:has-text("Delete")');
    await page.waitForTimeout(300);
    const chorusGone = !(await rig()).doc.nodes.some((n) => n.id === placed?.id);
    // the input: no Delete, the palette
    const inputBox = await box('#dap-rig-flow [data-node-id="input"]');
    await page.mouse.click(inputBox.left + inputBox.width / 2, inputBox.top + 10, { button: 'right' });
    await menuOpen();
    const inputItems = await menuItems(), inputPalette = await page.isVisible('#dap-rig-menu .dap-patch-menu-add');
    await page.keyboard.press('Escape');
    // a cable's menu: Delete cable
    const toReverb = await ports(port('input', 'out'), port('reverb', 'in'));
    await page.mouse.click(toReverb.mid.x, toReverb.mid.y, { button: 'right' });
    await menuOpen();
    const cableMenu = await page.waitForSelector('#dap-rig-menu .context-menu-item:has-text("Delete cable")', { timeout: 5_000 }).then(() => true, () => false);
    await page.click('#dap-rig-menu .context-menu-item:has-text("Delete cable")');
    await page.waitForTimeout(300);
    const afterMenu = await edgesNow();
    // a double click on a cable removes it
    const toSaturator = await ports(port('input', 'out'), port('saturator', 'in'));
    await page.mouse.dblclick(toSaturator.mid.x, toSaturator.mid.y);
    await page.waitForTimeout(300);
    const afterDouble = await edgesNow();
    // a cable pulled off its input into the void
    const intoMixer = await ports(port('reverb', 'out'), port('mixer', 'in1'));
    await page.mouse.move(intoMixer.to.x, intoMixer.to.y);
    await page.mouse.down();
    await page.mouse.move(intoMixer.to.x + 40, intoMixer.to.y + 60, { steps: 5 });
    await page.mouse.move(spot.x, spot.y, { steps: 5 });
    await page.mouse.up();
    await page.waitForTimeout(300);
    const afterPull = await edgesNow();
    // elsewhere a double click fits the view
    await page.click('#dap-rig .workflow-controls [data-workflow-control="zoom-in"]');
    const zoomed = await zoom();
    await page.mouse.dblclick(spot.x, spot.y);
    await page.waitForTimeout(300);
    const fitted = await zoom();
    checks.push(expect('a right click opens the palette on the canvas (adding there), Details and Delete on a module, the palette on the input, Delete on a cable; a double click removes a cable and elsewhere fits; a cable pulled off its input into the void is removed',
      paletteOpen && !!placed && Math.abs(placed.cx - spot.x) < 4 && moduleItems === 'Details|Delete Chorus' && chorusGone && inputItems === '' && inputPalette && cableMenu
        && !afterMenu.includes('input>reverb.in') && afterMenu.length === 4 && !afterDouble.includes('input>saturator.in') && afterDouble.length === 3 && !afterPull.includes('reverb>mixer.in1') && afterPull.length === 2 && Math.abs(fitted - zoomed) > 0.01,
      JSON.stringify({ paletteOpen, placed, spot: spot.x, moduleItems, chorusGone, inputItems, inputPalette, cableMenu, afterMenu, afterDouble, afterPull, zoomed, fitted })));
    await page.evaluate((d) => (window as unknown as { __rig: { editor: { load(doc: unknown, title: string): Promise<void> } } }).__rig.editor.load(d, 'Guitar rig'), saved);
    const start = await rig();
    const locked = start.doc.nodes.filter((n) => n.locked).length;
    const at = (d: Awaited<ReturnType<typeof rig>>, id: string) => { const n = d.doc.nodes.find((x) => x.id === id) as unknown as { x: number; y: number }; return `${n.x},${n.y}`; };
    // the output dragged by its title moves; Delete then leaves it, and so does the input deleted through the API
    // the reloaded patch's cards mount a frame or two after the load
    await page.waitForSelector('#dap-rig-flow [data-node-id="output"]', { timeout: 10_000 });
    const outCard = await page.evaluate(() => { const r = document.querySelector('#dap-rig-flow [data-node-id="output"]')!.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + 10 }; });
    await page.mouse.move(outCard.x, outCard.y);
    await page.mouse.down();
    await page.mouse.move(outCard.x + 60, outCard.y + 40, { steps: 6 });
    await page.mouse.up();
    const dragged = await rig();
    await page.keyboard.press('Delete');
    const stays = (await page.textContent('#dap-rig [data-rig-status]')) ?? '';
    await W(`(() => { const W = df$.shadcn.workflow, el = __rig.element; W.select(el, ['input']); W.action(el, 'delete'); })()`);
    await page.waitForTimeout(200);
    const kept = await rig();
    // the default rig also has a MIDI input and a MIDI output (requested 2026-12-09, plans/2026-12-09_17-05_recorders.md D4)
    const midiNodes = start.doc.nodes.filter((n) => n.type === 'patch/midi-input' || n.type === 'patch/midi-output').length;
    checks.push(expect('the rig: 7 nodes (a MIDI input and a MIDI output among them) and 5 cables; the input and output move when dragged and stay on Delete and on a delete through the API', start.doc.nodes.length === 7 && midiNodes === 2 && start.doc.edges.length === 5 && locked === 0
      && at(dragged, 'output') !== at(start, 'output') && /stay in the patch/.test(stays) && kept.doc.nodes.length === 7 && kept.doc.edges.length === 5,
      JSON.stringify({ nodes: start.doc.nodes.length, midiNodes, edges: start.doc.edges.length, locked, from: at(start, 'output'), to: at(dragged, 'output'), stays, kept: [kept.doc.nodes.length, kept.doc.edges.length] })));
    await page.selectOption('[data-rig-source]', 'rec:plucks');
    await page.waitForFunction(() => (window as unknown as { __rig: Rig }).__rig.doc().nodes.some((n) => (n as { data?: { source?: string } }).data?.source === 'rec:plucks'));
    await page.click('[data-rig-play]');
    const playing = await page.waitForFunction(() => (window as unknown as { __docs: { session: string | null } }).__docs.session === 'rig:live', null, { timeout: 20_000 }).then(() => true, () => false);
    await page.waitForTimeout(1500);
    const sounding = await listen(1500);
    const delay = Number.parseFloat((await page.getAttribute('#dap-share', 'data-delay')) ?? '');
    checks.push(expect('Play plays the rig on a recording, its delay in the footer under 30 ms', playing && sounding > 1e-3 && delay > 0 && delay < 30, JSON.stringify({ playing, sounding, delay })));
    await page.click('[data-rig-mute]');
    await page.waitForTimeout(400);
    const muted = await listen(800);
    await page.click('[data-rig-mute]');
    await page.waitForTimeout(400);
    const unmuted = await listen(800);
    checks.push(expect('the output node mutes the rig and unmutes it', muted < 1e-4 && unmuted > 1e-3, JSON.stringify({ muted, unmuted })));
    await page.dblclick('#dap-rig-flow [data-node-id="reverb"] .dap-rig-icon');
    const opened = await page.waitForSelector('#dap-win-reverb[open]', { timeout: 10_000 }).then(() => true, () => false);
    const knobs = await page.$$eval('#dap-win-reverb .knob', (k) => k.length);
    const pickers = await page.$$eval('#dap-win-reverb [data-card-input]', (k) => k.length);
    await page.waitForTimeout(600);
    const screens = await page.$$eval('#dap-win-reverb .dap-screen canvas', (cs) => cs.map((c) => (c as HTMLCanvasElement).width > 0));
    checks.push(expect('a double click on Reverb opens its window: its knobs and screens, no input picker', opened && knobs >= 10 && pickers === 0 && screens.length === 2 && screens.every(Boolean), JSON.stringify({ opened, knobs, pickers, screens })));
    await page.locator('#dap-win-reverb [data-power]').setChecked(false, { force: true });
    await page.waitForTimeout(300);
    const off = await listen(1000);
    await page.locator('#dap-win-reverb [data-power]').setChecked(true, { force: true });
    checks.push(expect('the reverb off still plays its input through', off > 1e-3, JSON.stringify({ off })));
    await W(`(() => { const W = df$.shadcn.workflow, el = __rig.element; const id = W.addNode(el, 'effects/chorus', { x: 330, y: 380 }); W.connect(el, { node: 'input', port: 'out' }, { node: id, port: 'in' }); W.connect(el, { node: id, port: 'out' }, { node: 'mixer', port: 'in3' }); })()`);
    // the default rig's seven nodes and the chorus
    const added = await page.waitForFunction(() => Object.keys((window as unknown as { __rig: Rig }).__rig.delays() ?? {}).length === 8, null, { timeout: 15_000 }).then(() => true, () => false);
    const withChorus = await listen(1000);
    await W(`(() => { const W = df$.shadcn.workflow, el = __rig.element; W.select(el, ['saturator']); W.action(el, 'delete'); })()`);
    await page.waitForTimeout(500);
    const after = await rig();
    const withoutSaturator = await listen(1000);
    checks.push(expect('a module added and cabled while the rig plays joins it; a module deleted leaves it playing', added && withChorus > 1e-3 && !after.doc.nodes.some((n) => n.id === 'saturator') && !Object.keys(after.delays ?? {}).includes('saturator') && withoutSaturator > 1e-3,
      JSON.stringify({ added, withChorus, nodes: after.doc.nodes.map((n) => n.id), delays: Object.keys(after.delays ?? {}), withoutSaturator })));
    await play();
    const stopped = await page.waitForFunction(() => (window as unknown as { __docs: { session: string | null } }).__docs.session === null, null, { timeout: 10_000 }).then(() => true, () => false);
    checks.push(expect('Stop ends the rig', stopped, String(stopped)));
    // A palette module's window shows its card's figures (P3): the equalizer's measured response and its band tabs, one
    // band's controls at a time; a tab shows its band.
    await W(`(() => { const W = df$.shadcn.workflow, el = __rig.element; window.__eq = W.addNode(el, 'effects/equalizer', { x: 330, y: 380 }); })()`);
    await page.waitForTimeout(300);
    await W(`__rig.details(window.__eq)`);
    const eqOpen = await page.waitForSelector('.dap-rig-window[open] [data-path="effects/equalizer"]', { timeout: 10_000 }).then(() => true, () => false);
    const eq = '.dap-rig-window[open]:has([data-path="effects/equalizer"])';
    const drawn = await page.waitForFunction((sel) => (document.querySelector(`${sel} [data-measured-response]`)?.innerHTML.length ?? 0) > 5000, eq, { timeout: 10_000 }).then(() => true, () => false);
    const shown = () => page.$$eval(`${eq} fieldset[data-group]`, (fs) => fs.filter((f) => (f as HTMLElement).offsetParent !== null).map((f) => (f as HTMLElement).dataset.group).join(','));
    const before = await shown();
    await page.click(`${eq} [data-band-select] .toggle[value="High"]`);
    const afterTab = await shown();
    checks.push(expect('a palette module\'s window has its card\'s figures: the equalizer\'s measured response and its band tabs', eqOpen && drawn && before === 'Low' && afterTab === 'High', JSON.stringify({ eqOpen, drawn, before, afterTab })));
    // Parameter cables (requested 2026-12-09, plans/2026-12-09_02-10_patch-components-param-cables.md R2): a patch of the
    // groove (its hi-hats are bright; the keys have too little above 1 kHz to tell) through a lowpass (svf_filter at
    // 262 Hz) with an LFO cabled to its cutoff by a whole turn, loaded into the editor. The LFO opens the filter in its rhythm, so the output's brightness (the energy of its first difference
    // over its energy, a 2048-sample window at a time) peaks high; the cable's panel sets the amount to 0 and the filter
    // stays closed.
    // a new cable takes the module's most audible knob: on the reverb its wet, not its first knob (the decay)
    await W(`(() => { const W = df$.shadcn.workflow, el = __rig.element; window.__rnd = W.addNode(el, 'modulators/random_lfo', { x: -10, y: 260 }); })()`);
    await page.waitForTimeout(200);
    await W(`df$.shadcn.workflow.connect(__rig.element, { node: window.__rnd, port: 'mod' }, { node: 'reverb', port: 'params' })`);
    const reverbTarget = await page.waitForFunction(() => (window as unknown as { __rig: { doc(): { edges: { type?: string; label?: string }[] } } }).__rig.doc().edges.find((e) => e.type === 'param')?.label ?? null, null, { timeout: 5_000 }).then((h) => h.jsonValue(), () => null);
    // Value and event cables (requested 2026-12-12: an arp could not play a square's note). A patch of an arp cabled to a
    // square's note at 100% (A3 then A4, a step a second at 120 BPM, the note knob at A2), a step gate cabled to an
    // envelope's gate and the envelope to the square's level (its knob at -60 dB, a whole turn up). The square plays
    // the arp's notes, and its level follows the steps: the output's loudest and quietest 10 ms differ by over 40 dB (60 dB measured), and the knobs show the patch's values.
    // A new cable from the arp to another square takes its note at 100%.
    await W(`(() => {
      const W = df$.shadcn.workflow, el = __rig.element, d = __rig.doc();
      const input = d.nodes.find((n) => n.id === 'input'), output = d.nodes.find((n) => n.id === 'output');
      const node = (path, id, x, y, params) => ({ ...W.node(el, path, { x, y }), id, title: id, data: { params } });
      window.__loaded = __rig.editor.load({ schemaVersion: 1, id: 'notes', title: 'Notes', groups: [], nodes: [input,
        node('producers/arp', 'arp', 0, 0, { from: 57, to: 69, step: 12, bpm: 120, division: 4 }),
        node('producers/square', 'square', 230, 0, { note: 45, level: -60 }),
        node('modulators/step_gate', 'steps', 0, 220, { bpm: 120, division: 1, length: 0.5 }),
        node('modulators/envelope', 'env', 230, 220, { attack: 0.002, decay: 0.05, sustain: 1, release: 0.02 }), output], edges: [
        { id: 'a', source: { node: 'square', port: 'out' }, target: { node: 'output', port: 'in' } },
        { id: 'n', source: { node: 'arp', port: 'mod' }, target: { node: 'square', port: 'params' }, type: 'param', label: 'note +100%', data: { targets: [{ param: 'note', amount: 1 }] } },
        { id: 'g', source: { node: 'steps', port: 'mod' }, target: { node: 'env', port: 'params' }, type: 'param', label: 'gate +100%', data: { targets: [{ param: 'gate', amount: 1 }] } },
        { id: 'l', source: { node: 'env', port: 'mod' }, target: { node: 'square', port: 'params' }, type: 'param', label: 'level +100%', data: { targets: [{ param: 'level', amount: 1 }] } },
      ] }, 'Notes');
    })()`);
    await W('window.__loaded');
    await play();
    const notesPlaying = await page.waitForFunction(() => (window as unknown as { __docs: { session: string | null } }).__docs.session === 'rig:live', null, { timeout: 20_000 }).then(() => true, () => false);
    await page.waitForTimeout(800);
    const heard = await page.evaluate(() => (window as unknown as { __docs: { record(s: number): Promise<{ samples: number[] }> } }).__docs.record(2.2));
    // the docs page's context rate (site/app.ts RATE)
    const rate = 48000, notesHeard = new Set<number>();
    // per 0.1 s window the strongest of A2, A3 and A4, where the envelope is open
    for (let at = 0; at + rate / 10 <= heard.samples.length; at += rate / 10) {
      const level = [45, 57, 69].map((n) => {
        const w = (2 * Math.PI * 440 * 2 ** ((n - 69) / 12)) / rate;
        let re = 0, im = 0;
        for (let i = 0; i < rate / 10; i++) { re += heard.samples[at + i]! * Math.cos(w * i); im += heard.samples[at + i]! * Math.sin(w * i); }
        return Math.hypot(re, im);
      });
      if (Math.max(...level) > 1) notesHeard.add([45, 57, 69][level.indexOf(Math.max(...level))]!);
    }
    const tens = Array.from({ length: Math.floor(heard.samples.length / (rate / 100)) }, (_, k) => Math.sqrt(heard.samples.slice(k * rate / 100, (k + 1) * rate / 100).reduce((e, v) => e + v * v, 0) / (rate / 100)));
    const gatedDb = 20 * Math.log10(Math.max(...tens) / Math.max(1e-9, Math.min(...tens)));
    // the patch's saved knob values are restored, not the knobs' defaults (a knob defuss-shadcn had not started dropped them)
    const knobsSeen = await page.evaluate(() => ['square:level', 'square:note', 'env:release', 'env:sustain', 'arp:from', 'steps:division'].map((k) => { const [n, p] = k.split(':'); return `${k}=${(document.querySelector(`#dap-win-${n} [data-param="${p}"]`) as HTMLInputElement | null)?.value}`; }).join(' '));
    await W(`(() => { const W = df$.shadcn.workflow, el = __rig.element; window.__sq2 = W.addNode(el, 'producers/square', { x: 460, y: 0 }); })()`);
    await page.waitForTimeout(200);
    await W(`df$.shadcn.workflow.connect(__rig.element, { node: 'arp', port: 'mod' }, { node: window.__sq2, port: 'params' })`);
    const arpTarget = await page.waitForFunction(() => (window as unknown as { __rig: { doc(): { edges: { id: string; type?: string; label?: string }[] } } }).__rig.doc().edges.find((e) => e.type === 'param' && !['n', 'g', 'l'].includes(e.id))?.label ?? null, null, { timeout: 5_000 }).then((h) => h.jsonValue(), () => null);
    checks.push(expect('a loaded patch restores its knobs; an arp cabled to a square\'s note plays its notes (A3, A4) whatever the note knob, a step gate cabled to an envelope\'s gate opens and closes it on the steps (the level it moves differs by over 40 dB), and a new cable from the arp takes the note at 100%',
      notesPlaying && notesHeard.has(57) && notesHeard.has(69) && !notesHeard.has(45) && gatedDb > 40 && arpTarget === 'note +100%'
      && knobsSeen === 'square:level=-60 square:note=45 env:release=0.02 env:sustain=1 arp:from=57 steps:division=1',
      JSON.stringify({ knobsSeen, notesPlaying, notes: [...notesHeard], gatedDb, arpTarget })));
    // The arp's steps as MIDI notes (requested 2026-12-13): an arp in C major, 60..72 in steps of two notes of the scale
    // (C4 E4 G4 B4, an eighth at 240 BPM), cabled from its MIDI out to a sine's MIDI in, plays those notes and none of
    // the scale's others; its window offers its key, scale and octave.
    await play();
    await page.waitForFunction(() => (window as unknown as { __docs: { session: string | null } }).__docs.session === null, null, { timeout: 10_000 }).catch(() => undefined);
    await W(`(() => {
      const W = df$.shadcn.workflow, el = __rig.element, d = __rig.doc();
      const input = d.nodes.find((n) => n.id === 'input'), output = d.nodes.find((n) => n.id === 'output');
      const node = (path, id, x, y, params) => ({ ...W.node(el, path, { x, y }), id, title: id, data: { params } });
      window.__loaded = __rig.editor.load({ schemaVersion: 1, id: 'arp-midi', title: 'Arp MIDI', groups: [], nodes: [input,
        node('producers/arp', 'arp', 0, 0, { from: 60, to: 72, step: 2, key: 0, scale: 1, bpm: 240, division: 10 }),
        node('producers/sine', 'sine', 230, 0, {}), output], edges: [
        { id: 'm', source: { node: 'arp', port: 'out' }, target: { node: 'sine', port: 'midi' } },
        { id: 'a', source: { node: 'sine', port: 'out' }, target: { node: 'output', port: 'in' } },
      ] }, 'Arp MIDI');
    })()`);
    await W('window.__loaded');
    await play();
    const arpPlaying = await page.waitForFunction(() => (window as unknown as { __docs: { session: string | null } }).__docs.session === 'rig:live', null, { timeout: 20_000 }).then(() => true, () => false);
    await page.waitForTimeout(800);
    const arpHeard = await page.evaluate(() => (window as unknown as { __docs: { record(s: number): Promise<{ samples: number[] }> } }).__docs.record(2.2));
    // per 0.1 s window the strongest note of C major from C4 to C5
    const scale = [60, 62, 64, 65, 67, 69, 71, 72], arpNotes = new Set<number>();
    for (let at = 0; at + rate / 10 <= arpHeard.samples.length; at += rate / 10) {
      const level = scale.map((n) => {
        const w = (2 * Math.PI * 440 * 2 ** ((n - 69) / 12)) / rate;
        let re = 0, im = 0;
        for (let i = 0; i < rate / 10; i++) { re += arpHeard.samples[at + i]! * Math.cos(w * i); im += arpHeard.samples[at + i]! * Math.sin(w * i); }
        return Math.hypot(re, im);
      });
      if (Math.max(...level) > 1) arpNotes.add(scale[level.indexOf(Math.max(...level))]!);
    }
    const choices = await page.evaluate(() => ['key', 'scale', 'octave'].map((p) => !!document.querySelector(`#dap-win-arp [data-param="${p}"]`)).join(' '));
    checks.push(expect('an arp\'s MIDI out plays its steps on a sine: C major in steps of two plays C4 E4 G4 B4 and no other note of the scale; its window offers its key, scale and octave',
      arpPlaying && [60, 64, 67, 71].every((n) => arpNotes.has(n)) && ![62, 65, 69].some((n) => arpNotes.has(n)) && choices === 'true true true',
      JSON.stringify({ arpPlaying, notes: [...arpNotes], choices })));
    await play();
    await page.waitForFunction(() => (window as unknown as { __docs: { session: string | null } }).__docs.session === null, null, { timeout: 10_000 }).catch(() => undefined);
    await W(`(() => {
      const W = df$.shadcn.workflow, el = __rig.element, d = __rig.doc();
      const input = { ...d.nodes.find((n) => n.id === 'input'), data: { source: 'rec:groove' } }, output = d.nodes.find((n) => n.id === 'output');
      const svf = { ...W.node(el, 'filters/svf_filter', { x: 230, y: 0 }), id: 'svf', title: 'Lowpass' }, lfo = { ...W.node(el, 'modulators/synth_lfo', { x: 0, y: 220 }), id: 'lfo', title: 'LFO' };
      window.__loaded = __rig.editor.load({ schemaVersion: 1, id: 'mod', title: 'Modulated', groups: [], nodes: [input, svf, lfo, output], edges: [
        { id: 'a', source: { node: 'input', port: 'out' }, target: { node: 'svf', port: 'in' } },
        { id: 'b', source: { node: 'svf', port: 'out' }, target: { node: 'output', port: 'in' } },
        { id: 'c', source: { node: 'lfo', port: 'mod' }, target: { node: 'svf', port: 'params' }, type: 'param', label: 'cutoff +100%', data: { targets: [{ param: 'cutoff', amount: 1 }] } },
      ] }, 'Modulated');
    })()`);
    await W('window.__loaded');
    await play();
    const modPlaying = await page.waitForFunction(() => (window as unknown as { __docs: { session: string | null } }).__docs.session === 'rig:live', null, { timeout: 20_000 }).then(() => true, () => false);
    await page.waitForTimeout(1500);
    const brightness = async () => {
      const { samples } = await page.evaluate(() => (window as unknown as { __docs: { record(s: number): Promise<{ samples: number[] }> } }).__docs.record(2.5));
      let best = 0;
      for (let at = 1; at + 2048 <= samples.length; at += 1024) {
        let e = 0, d = 0;
        for (let i = at; i < at + 2048; i++) { e += samples[i]! ** 2; d += (samples[i]! - samples[i - 1]!) ** 2; }
        if (e > 1e-6) best = Math.max(best, d / e);
      }
      return best;
    };
    const swept = await brightness();
    // the windows show it: the LFO's screen, once its window is open, draws its output as it moves, and the cutoff knob
    // carries the cable's ring
    const look = () => page.evaluate(() => {
      const c = document.querySelector<HTMLCanvasElement>('#dap-win-lfo .dap-screen canvas'), x = c?.getContext('2d');
      let sum = 0;
      if (c && x) { const px = x.getImageData(0, 0, c.width, c.height).data; for (let i = 1; i < px.length; i += 53) sum += px[i]!; }
      const knob = document.querySelector('#dap-win-svf [data-param="cutoff"]')?.closest('.knob');
      const rings = knob ? (window as unknown as { df$: { shadcn: { knob: { rings(el: Element): { label: string; amount: number }[] } } } }).df$.shadcn.knob.rings(knob) : [];
      return { sum, rings: rings.map((r) => `${r.label} ${r.amount}`).join() };
    });
    await W(`__rig.details('lfo')`);
    await page.waitForTimeout(500);
    const look1 = await look();
    await page.waitForTimeout(700);
    const look2 = await look();
    await W(`df$.shadcn.workflow.select(__rig.element, [], 'c')`);
    const panel = await page.waitForSelector('[data-patch-cable]:not([hidden]) [data-cable-param]', { timeout: 5_000 }).then(() => true, () => false);
    const target = await page.$eval('[data-cable-param]', (e) => (e as HTMLSelectElement).value).catch(() => '');
    await page.$eval('[data-cable-amount]', (e) => { const r = e as HTMLInputElement; r.value = '0'; r.dispatchEvent(new Event('input', { bubbles: true })); r.dispatchEvent(new Event('change', { bubbles: true })); });
    await page.waitForTimeout(800);
    const label = await page.evaluate(() => ((window as unknown as { __rig: { doc(): { edges: { id: string; label?: string }[] } } }).__rig.doc().edges.find((e) => e.id === 'c')?.label));
    const still = await brightness();
    checks.push(expect('an LFO cabled to a lowpass\'s cutoff opens it in its rhythm, its screen draws it moving and the cutoff knob shows its ring; its panel sets the amount to 0 and the lowpass stays closed; a cable to the reverb takes its wet', modPlaying && panel && target === 'cutoff' && label === 'cutoff +0%' && swept > 20 * still && swept > 0.05
      && look1.sum > 0 && look1.sum !== look2.sum && look1.rings === 'LFO 1' && reverbTarget === 'wet +50%',
      JSON.stringify({ modPlaying, panel, target, label, swept, still, look1, look2, reverbTarget })));
    await play();
    await page.waitForFunction(() => (window as unknown as { __docs: { session: string | null } }).__docs.session === null, null, { timeout: 10_000 }).catch(() => undefined);
    // Saved patches (requested 2026-12-09, R5): saved under a name in the browser's OPFS, opened again after an edit,
    // exported as a download, imported from that file, and deleted (a second press confirms).
    const title = () => page.textContent('#dap-rig [data-patch-title]');
    await page.click('[data-patch-files-open]');
    await page.fill('[data-patch-name]', 'E2E patch');
    await page.click('[data-patch-save] button[type="submit"]');
    const listed = await page.waitForSelector('[data-patch-item="E2E patch"]', { timeout: 10_000 }).then(() => true, () => false);
    await page.keyboard.press('Escape');
    await W(`(() => { const W = df$.shadcn.workflow, el = __rig.element; W.select(el, ['lfo']); W.action(el, 'delete'); })()`);
    const edited = (await rig()).doc.nodes.length;
    await page.click('[data-patch-files-open]');
    await page.click('[data-patch-item="E2E patch"] [data-patch-open]');
    await page.waitForTimeout(500);
    const reopened = await rig();
    const download = page.waitForEvent('download', { timeout: 10_000 });
    await page.click('[data-patch-files-open]');
    await page.click('[data-patch-export]');
    const file = await (await download).path();
    const text = (await Bun.file(file).text());
    // and as a rack file (.drack, plan 01 A3): the same modules through patchToRack, for headless rendering
    const rackDownload = page.waitForEvent('download', { timeout: 10_000 });
    await page.click('[data-patch-export-rack]');
    const rackFile = await rackDownload, rackText = await Bun.file(await rackFile.path()).text();
    checks.push(expect('the patch exports as a rack file (.drack) naming its modules\' processors', rackFile.suggestedFilename() === 'E2E-patch.drack' && rackText.includes('defuss-rack') && rackText.includes('filters/svf_filter') && rackText.includes('E2E patch'),
      JSON.stringify({ name: rackFile.suggestedFilename(), length: rackText.length, rack: rackText.includes('defuss-rack'), svf: rackText.includes('filters/svf_filter') })));
    await W(`(() => { const W = df$.shadcn.workflow, el = __rig.element; W.select(el, ['svf']); W.action(el, 'delete'); })()`);
    await page.setInputFiles('[data-patch-import]', file);
    await page.waitForTimeout(500);
    const imported = await rig();
    // a patch that uses a module this editor does not offer is refused, and the patch in the editor stays
    const statusBefore = (await rig()).doc.nodes.length;
    await page.setInputFiles('[data-patch-import]', { name: 'other.dpatch', mimeType: 'application/json', buffer: Buffer.from(text.replaceAll('filters/svf_filter', 'effects/distortion')) });
    const refused = await page.waitForFunction(() => /does not offer effects\/distortion/.test(document.querySelector('#dap-rig [data-rig-status]')?.textContent ?? ''), null, { timeout: 5_000 }).then(() => true, () => false);
    const unchanged = (await rig()).doc.nodes.length === statusBefore;
    // Delete asks once more on the same button, and keeps asking across a refresh of the list between the clicks: the
    // first click, then the panel closed and opened again, which lists anew and replaces the button, then the second.
    await page.click('[data-patch-files-open]');
    await page.click('[data-patch-item="E2E patch"] [data-patch-delete]');
    const asked = await page.waitForSelector('[data-patch-item="E2E patch"] [data-patch-delete][data-confirm]', { timeout: 5_000 });
    await page.keyboard.press('Escape');
    await page.click('[data-patch-files-open]');
    await page.waitForFunction((b) => !b!.isConnected, asked, { timeout: 5_000 });
    await page.click('[data-patch-item="E2E patch"] [data-patch-delete]');
    const deleted = await page.waitForSelector('[data-patch-item="E2E patch"]', { state: 'detached', timeout: 5_000 }).then(() => true, () => false);
    await page.keyboard.press('Escape');
    checks.push(expect('a patch saved under a name opens again after an edit, exports as a DSON file, imports from it, and is deleted; one with a module the editor does not offer is refused', listed && edited === 3 && reopened.doc.nodes.length === 4 && text.includes('defuss-patch') && text.includes('cutoff') && imported.doc.nodes.some((n) => n.id === 'svf') && (await title()) === 'E2E patch' && deleted && refused && unchanged,
      JSON.stringify({ listed, edited, reopened: reopened.doc.nodes.length, exported: text.length, imported: imported.doc.nodes.map((n) => n.id), deleted, refused, unchanged })));
    // Analyzers in the patch (requested 2026-12-09, plans/2026-12-09_16-30_rig-analyzers.md): the palette offers the
    // eleven (the analysis group and the peak meter); a patch of the keys runs them all, the loudness meter between
    // the input and the output (it passes its input on), the rest on branches of the input. Each window shows its
    // readings as its card does; a tool's option restarts it and is saved with the patch.
    await W(`(() => {
      const W = df$.shadcn.workflow, el = __rig.element, d = __rig.doc();
      const input = { ...d.nodes.find((n) => n.type === 'patch/input'), data: { source: 'rec:keys' } }, output = d.nodes.find((n) => n.type === 'patch/output');
      const types = [...document.querySelectorAll('#dap-rig-palette [data-workflow-type]')].map((b) => b.dataset.workflowType).filter((t) => t.startsWith('analysis/') || t === 'utilities/peak_meter');
      const nodes = types.map((t, k) => ({ ...W.node(el, t, { x: 230, y: k * 120 }), id: t.split('/')[1] }));
      const edges = [{ id: 'in', source: { node: 'input', port: 'out' }, target: { node: 'loudness_meter', port: 'in' } }, { id: 'out', source: { node: 'loudness_meter', port: 'out' }, target: { node: 'output', port: 'in' } },
        ...nodes.filter((n) => n.id !== 'loudness_meter').map((n) => ({ id: 'e-' + n.id, source: { node: 'input', port: 'out' }, target: { node: n.id, port: 'in' } }))];
      window.__analyzers = types;
      window.__loaded = __rig.editor.load({ schemaVersion: 1, id: 'an', title: 'Analyzers', groups: [], nodes: [input, ...nodes, output], edges }, 'Analyzers');
    })()`);
    await W('window.__loaded');
    const analyzers = await page.evaluate(() => (window as unknown as { __analyzers: string[] }).__analyzers);
    await play();
    const anPlaying = await page.waitForFunction(() => (window as unknown as { __docs: { session: string | null } }).__docs.session === 'rig:live', null, { timeout: 30_000 }).then(() => true, () => false);
    await W(`Promise.all(__rig.doc().nodes.filter((n) => n.type !== 'patch/input' && n.type !== 'patch/output').map((n) => __rig.details(n.id)))`);
    await page.waitForTimeout(6000);
    const passed = await listen(800);
    const read = () => page.evaluate(() => {
      const q = (id: string, s: string) => document.querySelector(`#dap-win-${id} ${s}`);
      const tacho = (id: string, name: string) => { const t = q(id, `[data-tacho="${name}"]`); return t ? (window as unknown as { df$: { shadcn: { tacho: { value(el: Element): number } } } }).df$.shadcn.tacho.value(t) : NaN; };
      return {
        delays: Object.keys((window as unknown as { __rig: { delays(): Record<string, unknown> | null } }).__rig.delays() ?? {}).length,
        momentary: tacho('loudness_meter', 'momentary'), integrated: q('loudness_meter', '[data-stat="integrated"]')?.textContent ?? '',
        peak: tacho('peak_meter', 'peakL'), correlation: q('correlation_meter', '[data-stat="correlation"]')?.textContent ?? '',
        key: (q('key_detect', '[data-key]') as HTMLElement | null)?.dataset.key ?? '', tempo: q('tempo_detect', '[data-status]')?.textContent ?? '',
        fft: q('fft', '[data-status]')?.textContent ?? '', pitch: q('basic_pitch', '[data-status]')?.textContent ?? '', chords: !!q('chords', '[data-result] [data-progress]'),
        labels: ['tapping', 'sung_notes', 'yin'].map((id) => q(id, '[data-screen-label]')?.textContent ?? '').join('|'),
      };
    });
    const an = await read();
    // the tempo detector's range restarts it and goes into the saved patch
    await page.selectOption('#dap-win-tempo_detect [data-option="range"]', '70-140');
    await page.waitForTimeout(800);
    const restarted = (await read()).tempo;
    const options = await page.evaluate(async () => ((await (window as unknown as { __rig: { editor: { snapshot(): Promise<{ nodes: { id: string; data: { options?: Record<string, string> } }[] }> } } }).__rig.editor.snapshot()).nodes.find((n) => n.id === 'tempo_detect')?.data.options?.range));
    await play();
    await page.waitForFunction(() => (window as unknown as { __docs: { session: string | null } }).__docs.session === null, null, { timeout: 10_000 }).catch(() => undefined);
    checks.push(expect('the palette offers the eleven analyzers; in a playing patch each window reads its input (loudness, peak, correlation, the key, the tempo, the FFT, Basic Pitch, the chords\' progress, taps, notes, pitch), the loudness meter passes its input on, and a tool\'s option restarts it and is saved',
      analyzers.length === 11 && anPlaying && an.delays === 13 && passed > 1e-3 && an.momentary > -40 && /LUFS/.test(an.integrated) && an.peak > -40 && an.correlation !== '' && an.key !== '' && /BPM/.test(an.tempo)
        && /transforms/.test(an.fft) && an.pitch.startsWith('Live:') && an.chords && an.labels.split('|').every((l) => /^live|^in$/.test(l)) && /^Listening…$|^Live: [01]\.\d s heard/.test(restarted) && options === '70-140',
      JSON.stringify({ analyzers, anPlaying, passed, ...an, restarted, options })));
    // The input choice persists (requested 2026-12-09, R3): a device the browser does not list (a remembered one before
    // the microphone is allowed) stays chosen after a reload, Play falls back to the default device for it, and the
    // devices are listed again by name with the choice kept.
    await page.evaluate(() => localStorage.setItem('defuss-audio-processors:input', JSON.stringify({ format: 'defuss-store', formatVersion: 1, version: 1, value: { value: 'device:gone' } })));
    await page.reload();
    await page.waitForFunction(() => crossOriginIsolated && (window as unknown as { __docs?: { ready: boolean } }).__docs?.ready, null, { timeout: 30_000 });
    const chosen = await page.$eval('[data-rig-source]', (e) => { const s = e as HTMLSelectElement; return `${s.value}|${s.selectedOptions[0]?.textContent}`; });
    await play();
    const onDevice = await page.waitForFunction(() => (window as unknown as { __docs: { session: string | null } }).__docs.session === 'rig:live', null, { timeout: 20_000 }).then(() => true, () => false);
    await page.waitForTimeout(800);
    const named = await page.$$eval('[data-rig-source] option', (os) => os.map((o) => o.textContent ?? ''));
    const stillKept = await page.$eval('[data-rig-source]', (e) => (e as HTMLSelectElement).value);
    await play();
    checks.push(expect('a remembered input stays chosen across a reload; Play falls back to the default device and lists the devices by name, the choice kept', chosen === 'device:gone|Last used input' && onDevice && named.some((n) => /Fake Audio Input/.test(n)) && stillKept === 'device:gone',
      JSON.stringify({ chosen, onDevice, named, stillKept })));
    log('rig', { sounding, delay, muted, off, swept, still });
  }
  // The recorders (requested 2026-12-09, plans/2026-12-09_17-05_recorders.md M3 to M5). In the rig, a sample recorder
  // on the keys with an LFO on its position: it records, loops into the output (heard), zooms from 20 px a sample to
  // the whole take, seeks on a click, loops a region dragged on its ruler, reverses, starts each positional pass where
  // the LFO says, overdubs inside the loop (louder, as long), downloads its take as a WAV, loads one from Select file
  // and from a drop, and clears. A MIDI recorder between a MIDI input on the demo phrase and a MIDI output records the
  // phrase, plays it to the output, downloads a MIDI file holding every kind of message it got (notes, a controller,
  // pitch bend, SysEx) and loads it back. Each recorder's card records and plays too.
  if (!only || only.includes('recorders')) {
    await stopAll();
    await page.goto(`${origin}/#/`);
    await page.waitForFunction(() => crossOriginIsolated && (window as unknown as { __docs?: { ready: boolean } }).__docs?.ready, null, { timeout: 30_000 });
    const W = (code: string) => page.evaluate(code);
    const listen = async (ms: number) => { await page.evaluate(() => { (window as unknown as { __docs: { peak: number } }).__docs.peak = 0; }); await page.waitForTimeout(ms); return (await state()).peak; };
    const data = (sel: string): Promise<Record<string, string | undefined>> => page.evaluate((s) => ({ ...document.querySelector<HTMLElement>(s)!.dataset }), sel);
    const offered = await page.$$eval('#dap-rig-palette [data-workflow-type]', (b) => b.map((x) => (x as HTMLElement).dataset.workflowType!).filter((t) => t.startsWith('recorders/') || t.startsWith('patch/midi')).sort());
    await W(`(async () => {
      const W = df$.shadcn.workflow, el = __rig.element, d = __rig.doc();
      const input = { ...d.nodes.find((n) => n.type === 'patch/input'), data: { source: 'rec:keys' } }, output = d.nodes.find((n) => n.type === 'patch/output');
      const rec = { ...W.node(el, 'recorders/sample_recorder', { x: 260, y: 60 }), id: 'rec' }, lfo = { ...W.node(el, 'modulators/synth_lfo', { x: 0, y: 260 }), id: 'lfo' };
      const mi = { ...W.node(el, 'patch/midi-input', { x: 0, y: 420 }), id: 'mi', data: { source: 'demo:phrase' } }, mrec = { ...W.node(el, 'recorders/midi_recorder', { x: 260, y: 400 }), id: 'mrec' }, mo = { ...W.node(el, 'patch/midi-output', { x: 520, y: 420 }), id: 'mo' };
      await __rig.editor.load({ schemaVersion: 1, id: 'recorders', title: 'Recorders', groups: [], nodes: [input, rec, lfo, mi, mrec, mo, output], edges: [
        { id: 'a', source: { node: input.id, port: 'out' }, target: { node: 'rec', port: 'in' } }, { id: 'b', source: { node: 'rec', port: 'out' }, target: { node: output.id, port: 'in' } },
        { id: 'p', source: { node: 'lfo', port: 'mod' }, target: { node: 'rec', port: 'params' }, type: 'param', data: { targets: [{ param: 'position', amount: 0.5 }] } },
        { id: 'm1', source: { node: 'mi', port: 'out' }, target: { node: 'mrec', port: 'in' } }, { id: 'm2', source: { node: 'mrec', port: 'out' }, target: { node: 'mo', port: 'in' } }] }, 'Recorders');
    })()`);
    await page.click('[data-rig-play]');
    const recPlaying = await page.waitForFunction(() => (window as unknown as { __docs: { session: string | null } }).__docs.session === 'rig:live', null, { timeout: 30_000 }).then(() => true, () => false);
    await W(`__rig.details('rec')`);
    const R = '#dap-win-rec .dap-recorder', M = '#dap-win-mrec .dap-recorder';
    const click = (sel: string) => page.$eval(sel, (b) => (b as HTMLElement).click());
    // a recorder attaches once its chain runs, a moment after the patch starts
    await page.waitForSelector(`${R}[data-rec-attached="true"]`, { timeout: 15_000 });
    const silentBefore = await listen(400);
    await click(`${R} [data-rec-record]`);
    await page.waitForTimeout(4300);
    await click(`${R} [data-rec-record]`);
    await page.waitForTimeout(150);
    const taken = await data(R);
    // zoom: 20 px a sample at the deepest, the whole take at the widest
    for (let k = 0; k < 24; k++) await click(`${R} [data-rec-chart="store"] [data-rec-zoom="in"]`);
    await page.waitForTimeout(150);
    const deep = Number((await data(R)).recZoom);
    for (let k = 0; k < 24; k++) await click(`${R} [data-rec-chart="store"] [data-rec-zoom="out"]`);
    await page.waitForTimeout(150);
    const wide = Number((await data(R)).recZoom), plotWidth = await page.$eval(`${R} [data-rec-chart="store"] canvas`, (c) => c.clientWidth);
    // a click in the middle seeks there; a drag on the ruler over the middle half loops it
    const canvas = await page.$eval(`${R} [data-rec-chart="store"] canvas`, (c) => { const r = c.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width }; });
    await page.mouse.click(canvas.x + canvas.w / 2, canvas.y + 80);
    await page.waitForTimeout(150);
    const seek = Number((await data(R)).recPlayhead);
    await page.mouse.move(canvas.x + canvas.w * 0.25, canvas.y + 8);
    await page.mouse.down();
    await page.mouse.move(canvas.x + canvas.w * 0.75, canvas.y + 8, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(150);
    const region = (await data(R)).recRegion!.split('-').map(Number) as [number, number];
    const heads = async (n: number) => { const out: number[] = []; for (let k = 0; k < n; k++) { await page.waitForTimeout(60); out.push(Number((await data(R)).recPlayhead)); } return out; };
    await click(`${R} [data-rec-loop]`);
    await click(`${R} [data-rec-play]`);
    const heard = await listen(600);
    const looped = await heads(45);
    await click(`${R} [data-rec-play]`);
    await click(`${R} [data-rec-reverse]`);
    await click(`${R} [data-rec-play]`);
    const reversed = await heads(10);
    await click(`${R} [data-rec-play]`);
    await click(`${R} [data-rec-reverse]`);
    await click(`${R} [data-rec-positional]`);
    await click(`${R} [data-rec-play]`);
    const positional = await heads(90);
    await click(`${R} [data-rec-play]`);
    await click(`${R} [data-rec-positional]`);
    const starts = (h: number[]) => h.filter((v, k) => k && v < h[k - 1]! - 0.05);
    // the WAV before and after an overdub of two passes of the loop
    const wav = async () => {
      const [download] = await Promise.all([page.waitForEvent('download'), click(`${R} [data-rec-download]`)]);
      await download.saveAs(wavPath);
      const bytes = readFileSync(wavPath), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      let sum = 0;
      for (let at = 44; at + 4 <= bytes.length; at += 4) sum += view.getFloat32(at, true) ** 2;
      return { name: download.suggestedFilename(), bytes: bytes.length, rms: Math.sqrt(sum / ((bytes.length - 44) / 4)), format: view.getUint16(20, true) };
    };
    const wavPath = join(root, 'output/e2e-recorder.wav'), before = await wav();
    await click(`${R} [data-rec-play]`);
    await page.waitForTimeout(150);
    await click(`${R} [data-rec-record]`);
    const dubbing = (await data(R)).recState;
    await page.waitForTimeout(2200);
    await click(`${R} [data-rec-record]`);
    await click(`${R} [data-rec-stop]`);
    await page.waitForTimeout(150);
    const after = await wav(), dubbedLength = Number((await data(R)).recLength);
    // Select file loads the downloaded WAV; a drop loads a 1.5 s tone; Clear empties
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), click(`${R} [data-rec-file]`)]);
    await chooser.setFiles(wavPath);
    await page.waitForTimeout(600);
    const selected = await data(R), selectedStatus = await page.textContent(`${R} [data-rec-status]`);
    await page.evaluate(async (sel) => {
      const { encodeWav } = await import('defuss-audio-processors' as string) as { encodeWav(rate: number, c: Float32Array[]): Uint8Array };
      const tone = Float32Array.from({ length: 72000 }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 440 * i) / 48000)), dt = new DataTransfer();
      dt.items.add(new File([encodeWav(48000, [tone, tone]) as BlobPart], 'tone.wav', { type: 'audio/wav' }));
      document.querySelector(`${sel} [data-rec-chart="input"]`)!.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
    }, R);
    await page.waitForTimeout(600);
    const dropped = Number((await data(R)).recLength);
    await click(`${R} [data-rec-clear]`);
    await page.waitForTimeout(150);
    const cleared = { recLength: (await data(R)).recLength, clearHidden: await page.$eval(`${R} [data-rec-clear]`, (b) => (b as HTMLElement).hidden), select: await page.isVisible(`${R} [data-rec-file]`) };
    const minPerPx = 1 / (48000 * 20), take = Number(taken.recLength);
    checks.push(expect('the sample recorder in the rig: it records, loops into the output (heard), zooms from 20 px a sample to the whole take, seeks on a click, loops a region dragged on its ruler',
      offered.join(',') === 'patch/midi-input,patch/midi-output,recorders/midi_recorder,recorders/sample_recorder' && recPlaying && silentBefore < 1e-3 && take > 3.8 && take < 4.8 && heard > 1e-3
        && Math.abs(deep - minPerPx) < 1e-12 && Math.abs(wide - take / plotWidth) < 1e-6 && Math.abs(seek - take / 2) < 0.05 && Math.abs(region[0] - take / 4) < 0.1 && Math.abs(region[1] - (3 * take) / 4) < 0.1
        && looped.every((h) => h >= region[0] - 0.01 && h <= region[1] + 0.01) && starts(looped).length >= 1,
      JSON.stringify({ offered: offered.length, recPlaying, silentBefore, take, heard, deep, wide, plotWidth, seek, region, looped: starts(looped) })));
    checks.push(expect('the sample recorder reverses, starts each positional pass where an LFO says, inside the region, and overdubs inside the loop: louder, as long; its WAV holds the take as 32-bit floats',
      // backwards, wrapping from the region's start to its end
      reversed.slice(1).every((h, k) => h <= reversed[k]! + 0.001 || (h > region[1] - 0.15 && reversed[k]! < region[0] + 0.15)) && reversed.slice(1).filter((h, k) => h < reversed[k]! - 0.01).length >= 5
        && new Set(starts(positional).map((h) => h.toFixed(1))).size >= 2 && starts(positional).every((h) => h >= region[0] - 0.01 && h <= region[1])
        && dubbing === 'recording' && after.rms > before.rms * 1.15 && Math.abs(dubbedLength - take) < 0.01 && before.name === 'sample-recorder.wav' && before.format === 3 && Math.abs(before.bytes - 44 - take * 48000 * 8) < 8 * 10,
      JSON.stringify({ reversed, positionalStarts: starts(positional), dubbing, before, after: after.rms, dubbedLength })));
    checks.push(expect('the sample recorder loads a WAV from Select file and from a drop, and Clear empties it',
      (selectedStatus ?? '').startsWith('Loaded') && Math.abs(Number(selected.recLength) - take) < 0.01 && Math.abs(dropped - 1.5) < 0.001 && cleared.recLength === '0.0000' && cleared.clearHidden && cleared.select,
      JSON.stringify({ selected: selected.recLength, selectedStatus, dropped, cleared })));
    // the MIDI recorder: the phrase as recorded, played to the MIDI output, as a MIDI file and back
    await W(`__rig.details('mrec')`);
    await page.waitForSelector(`${M}[data-rec-attached="true"]`, { timeout: 15_000 });
    await click(`${M} [data-rec-record]`);
    await page.waitForTimeout(4300);
    await click(`${M} [data-rec-record]`);
    await page.waitForTimeout(150);
    const mTake = Number((await data(M)).recLength), roll = await page.$eval(`${M} [data-rec-chart="store"] canvas`, (c) => { const g = (c as HTMLCanvasElement).getContext('2d')!, d = g.getImageData(0, 0, (c as HTMLCanvasElement).width, (c as HTMLCanvasElement).height).data; let lit = 0; for (let i = 0; i < d.length; i += 4) if (d[i]! > 200 && d[i + 2]! > 120 && d[i + 1]! < 140) lit++; return lit; });
    await click(`${M} [data-rec-loop]`);
    await click(`${M} [data-rec-play]`);
    await page.waitForTimeout(2500);
    const sent = Number(await page.$eval('#dap-rig-flow [data-node-id="mo"] [data-midi-activity]', (o) => (o as HTMLElement).dataset.midiActivity));
    await click(`${M} [data-rec-stop]`);
    const [midiDownload] = await Promise.all([page.waitForEvent('download'), click(`${M} [data-rec-download]`)]);
    const midiPath = join(root, 'output/e2e-recorder.mid');
    await midiDownload.saveAs(midiPath);
    const { readSmf } = await import('../src/recorders/smf.ts');
    const smf = readSmf(new Uint8Array(readFileSync(midiPath))), statuses = [...new Set(smf.messages.map((m) => m.data[0]! & 0xf0))].sort();
    await click(`${M} [data-rec-clear]`);
    const [midiChooser] = await Promise.all([page.waitForEvent('filechooser'), click(`${M} [data-rec-file]`)]);
    await midiChooser.setFiles(midiPath);
    await page.waitForTimeout(500);
    const reloaded = Number((await data(M)).recLength);
    checks.push(expect('the MIDI recorder in the rig: it records the demo phrase into a piano roll, plays it to the MIDI output, downloads a MIDI file with every kind of message it got (notes, a controller, pitch bend, SysEx), and loads it back',
      mTake > 3.8 && mTake < 4.8 && roll > 50 && sent > 4 && midiDownload.suggestedFilename() === 'midi-recorder.mid' && [0x80, 0x90, 0xb0, 0xe0, 0xf0].every((st) => statuses.includes(st)) && Math.abs(smf.duration - mTake) < 0.01 && Math.abs(reloaded - mTake) < 0.01,
      JSON.stringify({ mTake, roll, sent, statuses, duration: smf.duration, reloaded })));
    // the recorders' windows lie over the rig's bar
    await click('[data-rig-play]');
    // the cards
    const card = async (path: string, seconds: number) => {
      await page.evaluate((p) => { location.hash = `#/${p}`; }, path);
      const id = `#${path.replace('/', '-')}`;
      await page.waitForSelector(`${id}[data-ready]`, { timeout: 15_000 });
      await click(`${id} [data-action="live"]`);
      const live = await page.waitForFunction((p) => (window as unknown as { __docs: { session: string | null } }).__docs.session === `${p}:live`, path, { timeout: 15_000 }).then(() => true, () => false);
      await click(`${id} [data-rec-record]`);
      await page.waitForTimeout(seconds * 1000);
      await click(`${id} [data-rec-record]`);
      await click(`${id} [data-rec-loop]`);
      await click(`${id} [data-rec-play]`);
      await page.waitForTimeout(300);
      const peak = await listen(1200), d = await data(`${id} .dap-recorder`);
      const activity = await page.$eval(id, (c) => (c.querySelector('[data-midi-activity]') as HTMLElement | null)?.dataset.midiActivity ?? '');
      await click(`${id} [data-action="live"]`);
      return { live, length: Number(d.recLength), state: d.recState, peak, activity };
    };
    const sampleCard = await card('recorders/sample_recorder', 1.5), midiCard = await card('recorders/midi_recorder', 2.5);
    checks.push(expect('the recorders\' cards record and loop: the sample recorder the keys (heard), the MIDI recorder the demo phrase (sent)',
      sampleCard.live && sampleCard.length > 1.3 && sampleCard.state === 'playing' && sampleCard.peak > 1e-3 && midiCard.live && midiCard.length > 2.2 && Number(midiCard.activity) > 0,
      JSON.stringify({ sampleCard, midiCard })));
  }
  // MIDI into the producers and the MIDI transformer (requested 2026-12-09, plans/2026-12-09_22-58_midi-producers-transformer.md
  // M5, M6). In the rig, a MIDI input feeds a transformer, whose output plays a sine and goes to a MIDI output, with an
  // LFO cabled to the transformer's delay: the sine is silent while its MIDI input sends nothing, then plays the demo
  // phrase moved into D major, silent between the phrases; the repeater plays each note twice more, the LFO moving the
  // delay; the microtuner bends E down 50 cents; the humanizer in params mode delays each note by its timing knob and
  // offsets its velocity. On the cards, the sine and the envelope follow the demo phrase, and the transformer card
  // repeats it, heard on its triangle oscillator.
  if (!only || only.includes('midi')) {
    await stopAll();
    await page.goto(`${origin}/#/`);
    await page.waitForFunction(() => crossOriginIsolated && (window as unknown as { __docs?: { ready: boolean } }).__docs?.ready, null, { timeout: 30_000 });
    const W = (code: string) => page.evaluate(code);
    const record = (seconds: number) => page.evaluate((x) => (window as unknown as { __docs: { record(s: number): Promise<{ samples: number[] }> } }).__docs.record(x), seconds).then((r) => r.samples);
    // the notes a recording plays (each 40 ms window louder than -40 dBFS, its pitch from its rising zero crossings,
    // kept when three windows agree) and its quietest and loudest window
    const heard = (samples: number[]) => {
      const win = 1920, counts = new Map<number, number>();
      let quiet = Infinity, loud = 0;
      for (let s = 0; s + win <= samples.length; s += win) {
        let sum = 0;
        for (let k = s; k < s + win; k++) sum += samples[k]! ** 2;
        const rms = Math.sqrt(sum / win);
        quiet = Math.min(quiet, rms);
        loud = Math.max(loud, rms);
        if (rms < 0.01) continue;
        const ups: number[] = [];
        for (let k = s + 1; k < s + win; k++) if (samples[k - 1]! < 0 && samples[k]! >= 0) ups.push(k - 1 + samples[k - 1]! / (samples[k - 1]! - samples[k]!));
        if (ups.length < 4) continue;
        const note = Math.round(12 * Math.log2((ups.length - 1) / ((ups.at(-1)! - ups[0]!) / 48000) / 440) + 69);
        counts.set(note, (counts.get(note) ?? 0) + 1);
      }
      return { notes: [...counts].filter(([, c]) => c >= 3).map(([n]) => n).sort((a, b) => a - b), quiet, loud };
    };
    // a control of the transformer's window, set as its user would
    const set = (name: string, value: number) => page.evaluate(([n, v]) => {
      const input = document.querySelector<HTMLInputElement | HTMLSelectElement>(`#dap-win-tf [data-param="${n}"]`)!, knob = input.closest('.knob');
      input.value = String(v);
      if (knob) knob.dispatchEvent(new CustomEvent('knob-change', { detail: { value: v, committed: true } }));
      else input.dispatchEvent(new Event('change', { bubbles: true }));
    }, [name, value] as const);
    const sent = async (ms: number) => {
      const read = () => page.evaluate(() => ({ ...document.querySelector<HTMLElement>('#dap-win-tf .dap-rig-view')!.dataset }));
      const a = await read();
      await page.waitForTimeout(ms);
      const b = await read();
      const recent = (b.midiRecent ?? '').split(' ').filter(Boolean).map((r) => { const [m, delay] = r.split('+'), [status, d1, d2] = m!.split('.'); return { status: status!, d1: Number(d1), d2: Number(d2), delay: Number(delay) }; });
      return { notesIn: Number(b.midiIn) - Number(a.midiIn), notesOut: Number(b.midiOut) - Number(a.midiOut), recent };
    };
    const offered = await page.$$eval('#dap-rig-palette [data-workflow-type]', (b) => b.map((x) => (x as HTMLElement).dataset.workflowType!)
      .filter((t) => t.startsWith('producers/') || ['modulators/midi_transformer', 'modulators/trigger_random', 'modulators/envelope'].includes(t)).sort());
    const load = (source: string) => W(`(async () => {
      const W = df$.shadcn.workflow, el = __rig.element, d = __rig.doc();
      const input = d.nodes.find((n) => n.type === 'patch/input'), output = d.nodes.find((n) => n.type === 'patch/output');
      const node = (type, id, x, y, data = {}) => ({ ...W.node(el, type, { x, y }), id, data });
      await __rig.editor.load({ schemaVersion: 1, id: 'midi', title: 'MIDI', groups: [], nodes: [input, output, node('patch/midi-input', 'mi', 0, 200, { source: '${source}' }),
        node('modulators/midi_transformer', 'tf', 240, 200, { params: { key: 2 } }), node('producers/sine', 'sine', 480, 200), node('patch/midi-output', 'mo', 480, 380), node('modulators/synth_lfo', 'lfo', 0, 380)], edges: [
        { id: 'm1', source: { node: 'mi', port: 'out' }, target: { node: 'tf', port: 'in' } }, { id: 'm2', source: { node: 'tf', port: 'out' }, target: { node: 'sine', port: 'midi' } },
        { id: 'm3', source: { node: 'tf', port: 'out' }, target: { node: 'mo', port: 'in' } }, { id: 'a1', source: { node: 'sine', port: 'out' }, target: { node: output.id, port: 'in' } },
        { id: 'p1', source: { node: 'lfo', port: 'mod' }, target: { node: 'tf', port: 'params' }, type: 'param', data: { targets: [{ param: 'delay', amount: 0.25 }] } }] }, 'MIDI');
    })()`);
    await load('none');
    await page.click('[data-rig-play]');
    const playing = await page.waitForFunction(() => (window as unknown as { __docs: { session: string | null } }).__docs.session === 'rig:live', null, { timeout: 30_000 }).then(() => true, () => false);
    await page.waitForSelector('#dap-win-tf .dap-rig-view', { state: 'attached', timeout: 15_000 });
    await page.waitForTimeout(1500);
    const unplayed = heard(await record(0.8));
    await load('demo:phrase');
    await page.waitForTimeout(600);
    const played = heard(await record(2.6));
    checks.push(expect('the rig offers every producer, the trigger random, the envelope and the MIDI transformer; a sine whose MIDI sends nothing is silent, and it plays the demo phrase moved into D major, silent between the phrases',
      offered.length === 18 && playing && unplayed.loud < 1e-4 && played.notes.join() === '59,64,67,71' && played.quiet < 1e-3 && played.loud > 0.02,
      JSON.stringify({ offered, playing, unplayed, played })));
    // the repeater: each note and two copies, an LFO moving the delay
    await set('algorithm', 1);
    await set('repeats', 2);
    const repeated = await sent(2500), ons = repeated.recent.filter((r) => r.status === '90');
    // a note-on's three note-ons arrive together, so the newest nine are the newest three notes; the monitor rounds each
    // delay to a millisecond, so twice the first copy's may differ from the second's by one
    const tail = ons.slice(-9), firsts = [0, 3, 6].map((k) => tail[k + 1]?.delay);
    const triples = tail.length === 9 && [0, 3, 6].every((k) => tail[k]!.delay === 0 && Math.abs(tail[k + 2]!.delay - 2 * tail[k + 1]!.delay) <= 1 && tail[k + 1]!.d1 === tail[k]!.d1 && tail[k + 2]!.d1 === tail[k]!.d1);
    // the microtuner: E 50 cents down, a bend of 8192 - 2048 before it
    await set('algorithm', 2);
    await set('tuneE', -50);
    const tuned = await sent(2200);
    const bendE = tuned.recent.findIndex((r, k) => r.status === 'e0' && tuned.recent[k + 1]?.status === '90' && tuned.recent[k + 1]?.d1 === 64);
    // the humanizer in params mode: 40 ms late, velocity 96 - 20
    await set('algorithm', 3);
    await set('mode', 1);
    await set('timing', 40);
    await set('velocity', -20);
    await set('detune', 0);
    const human = await sent(2200), late = human.recent.filter((r) => r.status === '90').slice(-4);
    checks.push(expect('the transformer in the rig: the repeater plays each note and two copies, the second twice as late as the first, the LFO moving the delay; the microtuner bends E 50 cents down; the humanizer delays and softens each note as its knobs say',
      repeated.notesOut === 3 * repeated.notesIn && repeated.notesIn > 3 && triples && new Set(firsts).size > 1
        && bendE >= 0 && tuned.recent[bendE]!.d1 === 0 && tuned.recent[bendE]!.d2 === 48
        && late.length === 4 && late.every((r) => r.delay === 40 && r.d2 === 76),
      JSON.stringify({ in: repeated.notesIn, out: repeated.notesOut, firsts, triples, ons: tail.map((r) => `${r.d1}+${r.delay}`).join(' '), bendE, bend: tuned.recent[bendE], tuned: tuned.recent.slice(-6).map((r) => `${r.status}.${r.d1}.${r.d2}`).join(' '), late: late.map((r) => `${r.d2}+${r.delay}`).join(' ') })));
    // a sample source plays the keys, restarted and transposed by each note, silent between the phrases
    await W(`(async () => {
      const W = df$.shadcn.workflow, el = __rig.element, d = __rig.doc();
      const input = d.nodes.find((n) => n.type === 'patch/input'), output = d.nodes.find((n) => n.type === 'patch/output');
      await __rig.editor.load({ schemaVersion: 1, id: 'sampler', title: 'Sampler', groups: [], nodes: [input, output, { ...W.node(el, 'patch/midi-input', { x: 0, y: 200 }), id: 'mi', data: { source: 'demo:phrase' } }, { ...W.node(el, 'producers/sample_source', { x: 240, y: 200 }), id: 'ss' }], edges: [
        { id: 'm1', source: { node: 'mi', port: 'out' }, target: { node: 'ss', port: 'midi' } }, { id: 'a1', source: { node: 'ss', port: 'out' }, target: { node: output.id, port: 'in' } }] }, 'Sampler');
    })()`);
    await page.waitForTimeout(1200);
    const sampler = heard(await record(2.6));
    checks.push(expect('a sample source in the rig plays the keys on the demo phrase\'s notes and falls silent between the phrases', sampler.loud > 0.01 && sampler.quiet < 1e-3, JSON.stringify(sampler)));
    // the reverb takes MIDI (requested 2026-12-12): the demo phrase's sustain pedal and C4 hold its Freeze and release it
    // (defuss-reverb's map), which its window shows; the window holds defuss-reverb's own figures over the knobs
    await W(`(async () => {
      const W = df$.shadcn.workflow, el = __rig.element, d = __rig.doc();
      const input = d.nodes.find((n) => n.type === 'patch/input'), output = d.nodes.find((n) => n.type === 'patch/output');
      await __rig.editor.load({ schemaVersion: 1, id: 'reverb-midi', title: 'Reverb MIDI', groups: [], nodes: [input, output, { ...W.node(el, 'patch/midi-input', { x: 0, y: 200 }), id: 'mi', data: { source: 'demo:phrase' } }, { ...W.node(el, 'effects/defuss_reverb', { x: 240, y: 0 }), id: 'rv' }], edges: [
        { id: 'a0', source: { node: input.id, port: 'out' }, target: { node: 'rv', port: 'in' } }, { id: 'm1', source: { node: 'mi', port: 'out' }, target: { node: 'rv', port: 'midi' } },
        { id: 'a1', source: { node: 'rv', port: 'out' }, target: { node: output.id, port: 'in' } }] }, 'Reverb MIDI');
    })()`);
    const freeze = '#dap-win-rv [data-param="freeze"]', checked = (want: boolean) => page.waitForFunction(([s, w]) => document.querySelector<HTMLInputElement>(s as string)?.checked === w, [freeze, want] as const, { timeout: 6000 }).then(() => true, () => false);
    const held = await checked(true), released = await checked(false);
    const reverbFigures = await page.$$eval('#dap-win-rv .dr-figures', (f) => f.length);
    checks.push(expect('the reverb in the rig takes MIDI: the demo phrase\'s sustain pedal and C4 hold its Freeze and release it, and its window shows defuss-reverb\'s figures',
      held && released && reverbFigures === 1, JSON.stringify({ held, released, reverbFigures })));
    // the drum machines take MIDI (requested 2026-12-12: the 808 and 909 as producers that receive MIDI, their UIs in the
    // module window): the demo beat plays the 909 in the rig, and its window holds the package's face with running knobs
    await W(`(async () => {
      const W = df$.shadcn.workflow, el = __rig.element, d = __rig.doc();
      const input = d.nodes.find((n) => n.type === 'patch/input'), output = d.nodes.find((n) => n.type === 'patch/output');
      await __rig.editor.load({ schemaVersion: 1, id: 'drums', title: 'Drums', groups: [], nodes: [input, output, { ...W.node(el, 'patch/midi-input', { x: 0, y: 200 }), id: 'mi', data: { source: 'demo:beat' } }, { ...W.node(el, 'producers/dm909', { x: 240, y: 0 }), id: 'dm' }], edges: [
        { id: 'm1', source: { node: 'mi', port: 'out' }, target: { node: 'dm', port: 'midi' } },
        { id: 'a1', source: { node: 'dm', port: 'out' }, target: { node: output.id, port: 'in' } }] }, 'Drums');
    })()`);
    await page.waitForSelector('#dap-win-dm .dmx-machine', { state: 'attached', timeout: 10_000 }).catch(() => {});
    const beat = heard(await record(2.6));
    const face = await page.$$eval('#dap-win-dm .dmx-machine .knob', (k) => ({ knobs: k.length, running: k.filter((e) => (e as HTMLElement & { api?: unknown }).api).length }));
    checks.push(expect('the 909 in the rig plays the demo beat, and its window shows the drum machine\'s face with its 27 knobs running',
      beat.loud > 0.02 && face.knobs === 27 && face.running === 27, JSON.stringify({ beat: { loud: beat.loud, quiet: beat.quiet }, face })));
    // the defuss-va-synth instruments take MIDI as bytes (requested 2026-12-12): the demo phrase plays the LA-303 in the
    // rig, and its window holds its seven knobs and the waveform select
    await W(`(async () => {
      const W = df$.shadcn.workflow, el = __rig.element, d = __rig.doc();
      const input = d.nodes.find((n) => n.type === 'patch/input'), output = d.nodes.find((n) => n.type === 'patch/output');
      await __rig.editor.load({ schemaVersion: 1, id: 'acid', title: 'Acid', groups: [], nodes: [input, output, { ...W.node(el, 'patch/midi-input', { x: 0, y: 200 }), id: 'mi', data: { source: 'demo:phrase' } }, { ...W.node(el, 'producers/la303', { x: 240, y: 0 }), id: 'la' }], edges: [
        { id: 'm1', source: { node: 'mi', port: 'out' }, target: { node: 'la', port: 'midi' } },
        { id: 'a1', source: { node: 'la', port: 'out' }, target: { node: output.id, port: 'in' } }] }, 'Acid');
    })()`);
    await page.waitForSelector('#dap-win-la [data-param="waveform"]', { state: 'attached', timeout: 10_000 }).catch(() => {});
    const acid = heard(await record(2.6));
    const panel = await page.$$eval('#dap-win-la', (w) => ({ knobs: w[0]?.querySelectorAll('.knob').length ?? 0, selects: w[0]?.querySelectorAll('select[data-param]').length ?? 0 }));
    // VERIFIED (2026-12-12): at its power-on knobs (cutoff and resonance at half) its loudest 40 ms reads -37 dBFS here,
    // and a window between the phrases 0
    checks.push(expect('the LA-303 in the rig plays the demo phrase, and its window shows its seven knobs and its waveform',
      acid.loud > 0.005 && acid.quiet < 1e-4 && panel.knobs === 7 && panel.selects === 1, JSON.stringify({ acid: { loud: acid.loud, quiet: acid.quiet }, panel })));
    // and an arp's MIDI out plays it (requested 2026-12-13: the arp plays any module that takes MIDI), A minor from A2
    await W(`(async () => {
      const W = df$.shadcn.workflow, el = __rig.element, d = __rig.doc();
      const input = d.nodes.find((n) => n.type === 'patch/input'), output = d.nodes.find((n) => n.type === 'patch/output');
      await __rig.editor.load({ schemaVersion: 1, id: 'arp-acid', title: 'Arp acid', groups: [], nodes: [input, output, { ...W.node(el, 'producers/arp', { x: 0, y: 200 }), id: 'arp', data: { params: { from: 45, to: 57, step: 2, key: 9, scale: 2, bpm: 240, division: 10 } } }, { ...W.node(el, 'producers/la303', { x: 240, y: 0 }), id: 'la' }], edges: [
        { id: 'm1', source: { node: 'arp', port: 'out' }, target: { node: 'la', port: 'midi' } },
        { id: 'a1', source: { node: 'la', port: 'out' }, target: { node: output.id, port: 'in' } }] }, 'Arp acid');
    })()`);
    await page.waitForSelector('#dap-win-la [data-param="waveform"]', { state: 'attached', timeout: 10_000 }).catch(() => {});
    const arped = heard(await record(2.6));
    checks.push(expect('an arp\'s MIDI out plays the LA-303 in the rig', arped.loud > 0.005, JSON.stringify({ loud: arped.loud, notes: arped.notes })));
    // the LM-1 takes MIDI through its map (requested 2026-12-12): the demo phrase plays Libre Studio's Tine keys (sound 1)
    // in the rig, its release at 20 ms. Why: the phrase leaves 0.1 s between the damper's release and its next loop,
    // where the default release (0.3 s) still sounds (quietest 40 ms 0.011 and 0.115 in two full runs, 2026-12-13)
    await W(`(async () => {
      const W = df$.shadcn.workflow, el = __rig.element, d = __rig.doc();
      const input = d.nodes.find((n) => n.type === 'patch/input'), output = d.nodes.find((n) => n.type === 'patch/output');
      await __rig.editor.load({ schemaVersion: 1, id: 'keys', title: 'Keys', groups: [], nodes: [input, output, { ...W.node(el, 'patch/midi-input', { x: 0, y: 200 }), id: 'mi', data: { source: 'demo:phrase' } }, { ...W.node(el, 'producers/lm1', { x: 240, y: 0 }), id: 'lm', data: { params: { sound: 1, release: 0.02 } } }], edges: [
        { id: 'm1', source: { node: 'mi', port: 'out' }, target: { node: 'lm', port: 'midi' } },
        { id: 'a1', source: { node: 'lm', port: 'out' }, target: { node: output.id, port: 'in' } }] }, 'Keys');
    })()`);
    await page.waitForSelector('#dap-win-lm [data-param="sound"]', { state: 'attached', timeout: 10_000 }).catch(() => {});
    const keys = heard(await record(2.6));
    checks.push(expect('the LM-1 in the rig plays the demo phrase on its collection, silent between the phrases', keys.loud > 0.01 && keys.quiet < 1e-4, JSON.stringify({ loud: keys.loud, quiet: keys.quiet })));
    await page.click('[data-rig-play]');
    // the cards: a sine and an envelope on the demo phrase, the transformer repeating it on its triangle
    const card = async (path: string, before: (id: string) => Promise<void>) => {
      await page.evaluate((p) => { location.hash = `#/${p}`; }, path);
      const id = `#${path.replace('/', '-')}`;
      await page.waitForSelector(`${id}[data-ready]`, { timeout: 15_000 });
      await before(id);
      await page.$eval(`${id} [data-action="live"]`, (b) => (b as HTMLElement).click());
      const live = await page.waitForFunction((p) => (window as unknown as { __docs: { session: string | null } }).__docs.session === `${p}:live`, path, { timeout: 15_000 }).then(() => true, () => false);
      await page.waitForTimeout(500);
      const out = heard(await record(2.6));
      const d: Record<string, string | undefined> = await page.evaluate((s) => ({ ...document.querySelector<HTMLElement>(s)!.dataset, sent: document.querySelector<HTMLElement>(`${s} [data-midi-activity]`)?.dataset.midiActivity }), id);
      await page.$eval(`${id} [data-action="live"]`, (b) => (b as HTMLElement).click());
      return { live, ...out, in: Number(d.midiIn ?? 0), out: Number(d.midiOut ?? 0), sent: Number(d.sent ?? 0) };
    };
    const demo = (id: string) => page.selectOption(`${id} [data-card-midi-in]`, 'demo:phrase').then(() => undefined);
    const sine = await card('producers/sine', demo), envelope = await card('modulators/envelope', demo);
    const transformer = await card('modulators/midi_transformer', async (id) => { await page.selectOption(`${id} [data-param="algorithm"]`, '1'); });
    // the 808's card starts on the demo beat (site/catalog.ts CARD_MIDI); the 909's pad strikes its kick with no MIDI
    const dm808Card = await card('producers/dm808', async () => {});
    await page.evaluate(() => { location.hash = '#/producers/dm909'; });
    await page.waitForSelector('#producers-dm909[data-ready]', { timeout: 15_000 });
    await page.selectOption('#producers-dm909 [data-card-midi-in]', 'none');
    await page.$eval('#producers-dm909 [data-action="live"]', (b) => (b as HTMLElement).click());
    await page.waitForFunction(() => (window as unknown as { __docs: { session: string | null } }).__docs.session === 'producers/dm909:live', null, { timeout: 15_000 });
    // the module runs once its worklet has compiled it and warmed its circuits: its output turns from exact zeros to noise
    let silent = heard(await record(0.3));
    for (let k = 0; k < 20 && silent.loud === 0; k++) silent = heard(await record(0.3));
    // the pad pressed 0.3 s into a 1.2 s recording, both timed in the page
    const pad = heard(await page.evaluate(async () => {
      const take = (window as unknown as { __docs: { record(s: number): Promise<{ samples: number[] }> } }).__docs.record(1.2);
      await new Promise((f) => setTimeout(f, 300));
      document.querySelector<HTMLElement>('#producers-dm909 [data-event="kick"]')!.click();
      return (await take).samples;
    }));
    await page.$eval('#producers-dm909 [data-action="live"]', (b) => (b as HTMLElement).click());
    checks.push(expect('the drum machines\' cards: the 808 plays the demo beat it starts on; the 909 is silent until its kick pad strikes',
      dm808Card.live && dm808Card.loud > 0.01 && silent.loud < 1e-3 && pad.loud > 0.02, JSON.stringify({ dm808: dm808Card, silent: silent.loud, pad: pad.loud })));
    checks.push(expect('the cards: the sine plays the demo phrase and the envelope opens and closes with it; the transformer card repeats each note three times, sends them and plays them',
      sine.live && sine.notes.join() === '60,64,67,72' && sine.quiet < 1e-3 && envelope.live && envelope.loud > 0.01 && envelope.quiet < envelope.loud / 30
        && transformer.live && transformer.in > 2 && transformer.out === 4 * transformer.in && transformer.sent > 0 && transformer.loud > 0.01,
      JSON.stringify({ sine, envelope, transformer })));
  }
  // The search (requested 2026-12-07): ⌘K opens the palette, a query lists the module and Enter opens its card; typing in
  // the header's field opens the palette with the text. ?models=off keeps it lexical, so this run, like the rest, loads
  // only the page's own files.
  if (!only || only.includes('search')) {
    await stopAll();
    await page.goto(`${origin}/?models=off#/`);
    await page.waitForFunction(() => crossOriginIsolated && (window as unknown as { __docs?: { ready: boolean } }).__docs?.ready, null, { timeout: 30_000 });
    await page.keyboard.press('ControlOrMeta+k');
    const opened = await page.waitForSelector('#dap-command[open]', { timeout: 5_000 }).then(() => true, () => false);
    await page.fill('#dap-command .command-input', 'tape stop');
    await page.waitForSelector('#dap-command .command-item[data-href="#/effects/tape_stop"]', { timeout: 10_000 }).catch(() => {});
    const first = await page.getAttribute('#dap-command .command-item', 'data-href').catch(() => null);
    await page.keyboard.press('Enter');
    const card = await page.waitForSelector('#effects-tape_stop[data-ready]', { timeout: 10_000 }).then(() => true, () => false);
    const closed = await page.evaluate(() => !document.querySelector<HTMLDialogElement>('#dap-command')!.open);
    await page.focus('#dap-search');
    await page.keyboard.type('mixer');
    const listed = await page.waitForSelector('#dap-command .command-item[data-href="#/utilities/mixer"]', { timeout: 10_000 }).then(() => true, () => false);
    const typed = await page.inputValue('#dap-command .command-input');
    const mode = (await page.textContent('[data-search-mode]')) ?? '';
    await page.keyboard.press('Escape');
    checks.push(expect('⌘K and the header field search the modules, and a result opens its card', opened && first === '#/effects/tape_stop' && card && closed && listed && typed === 'mixer' && /models off/.test(mode),
      JSON.stringify({ opened, first, card, closed, listed, typed, mode })));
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
} else log('docs e2e passed', { runs: runs.length, slowest: runs.length ? runs.reduce((a, b) => (b.ms > a.ms ? b : a)).card : '-' });
