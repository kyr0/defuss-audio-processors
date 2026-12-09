/** The docs page's entry: wires the module browser, the transport (volume, output meter, the live chain's processing
 * delay, panic), the light/dark switch, and the routes. Routes are hash URLs (#/effects/reverb), so any static host
 * serves every one: #/ shows the sections, #/<section> its modules, #/<section>/<module> the module's card, which is
 * built then from its template, so the page holds one card's controls at a time. VERIFIED: e2e/docs.ts opens the page from a header-less static server, waits for
 * __docs.ready, and drives every card through these listeners. */
import { createRouter } from 'defuss-dom-router';
import { ArrowLeft, ArrowLeftRight, ArrowRight, Circle, Copy, Cpu, Crosshair, Download, FileUp, FolderOpen, KeyboardMusic, Maximize, Mic, Minimize, Moon, MoveHorizontal, Pause, Piano, Play, Plus, Radio, Redo2, Repeat, Save, Search, SlidersHorizontal, Square, Sun, Trash2, Undo2, Unplug, Upload, Volume2, VolumeX, X, Zap, ZoomIn, ZoomOut, createIcons } from 'lucide';
import { graphInput } from 'defuss-audio-processors';
import { active, end, liveReady, onSession, RATE, RingReader } from './audio.ts';
import { setVolume, shadcn, supersede, type Card } from './card.ts';
import { bindTempoKnob } from './tempo.ts';
import { bindSearch } from './search.ts';
import { animate, resetPalette } from 'defuss-audio-processors/ui/draw';
import { ProcessorCard } from './processor-card.ts';
import { RecorderCard } from './recorder-card.ts';
import { TransformerCard } from './transformer-card.ts';
import { ToolCard } from './tool-card.ts';
import { mountRig } from './rig/editor.ts';
import { BUFFERS, DEFAULT_BUFFER, formatShare, holdPeak, renderShare, trim, windowShare, type Load, type Share } from './share.ts';

const log = (msg: string, kv: Record<string, unknown> = {}) =>
  console.info(`${new Date().toISOString()} INFO ${msg}`, ...Object.entries(kv).map(([k, v]) => `${k}=${v}`));

const icons = () => createIcons({ icons: { ArrowLeft, ArrowLeftRight, ArrowRight, Circle, Copy, Cpu, Crosshair, Download, FileUp, FolderOpen, KeyboardMusic, Maximize, Mic, Minimize, Moon, MoveHorizontal, Pause, Piano, Play, Plus, Radio, Redo2, Repeat, Save, Search, SlidersHorizontal, Square, Sun, Trash2, Undo2, Unplug, Upload, Volume2, VolumeX, X, Zap, ZoomIn, ZoomOut } });
icons();

// Knob readouts for MIDI-note parameters: the frequency, as the knob's unit says nothing about Hz.
shadcn().knob.format('note', (v) => {
  const f = 440 * 2 ** ((v - 69) / 12);
  return f >= 1000 ? `${(f / 1000).toFixed(2)} kHz` : `${f.toFixed(f < 100 ? 1 : 0)} Hz`;
});

// The module browser (site/catalog.ts, renderBrowser): one view at a time, each from its template.
const browser = document.querySelector<HTMLElement>('[data-browser-view]')!;
const browserTitle = document.querySelector<HTMLElement>('[data-browser-title]')!;
const back = document.querySelector<HTMLAnchorElement>('[data-back]')!;
const headIcons = [...document.querySelectorAll<SVGElement>('[data-head-icon]')];
const views = new Map([...document.querySelectorAll<HTMLTemplateElement>('template[data-view]')].map((t) => [t.dataset.view!, t]));
const pageTitle = document.title;
/** The card of the module shown, if one is. */
let current: Card | RecorderCard | TransformerCard | null = null;
let shown = 0;

/** Shows the view of `key` ('' the sections, a section's id, or a module's path); leaving a module ends its demo and
 * drops its pending render. `focus` moves the focus to the view's title, as the link clicked has left the page. */
async function show(key: string, focus: boolean): Promise<void> {
  const view = views.get(key) ?? views.get('')!, ticket = ++shown, s = active();
  if (current) {
    supersede();
    if (s?.card === current.path) end(s);
  }
  current = null;
  browser.replaceChildren(view.content.cloneNode(true));
  browserTitle.textContent = view.dataset.title!;
  back.hidden = !view.dataset.view;
  back.href = `#/${view.dataset.back ?? ''}`;
  // a section's view shows its picture in front of its title; the home view and the modules' views show none
  for (const i of headIcons) i.toggleAttribute('hidden', i.dataset.headIcon !== view.dataset.view);
  icons();
  if (focus) browserTitle.focus({ preventScroll: true });
  const el = browser.querySelector<HTMLElement>('.dap-card');
  document.title = el ? `${el.dataset.name} - ${pageTitle}` : pageTitle;
  if (!el) return;
  // the knobs, envelopes and tachos initialise markup as it enters the page; the card binds to them after
  await new Promise((r) => requestAnimationFrame(r));
  if (ticket !== shown) return;
  current = el.dataset.inputs !== undefined ? new ProcessorCard(el) : el.dataset.kind?.endsWith('recorder') ? new RecorderCard(el)
    : el.dataset.kind === 'midi-transformer' ? new TransformerCard(el) : new ToolCard(el);
  current.sessionChanged(active());
  await current.ready;
  if (ticket !== shown) return;
  el.setAttribute('data-ready', '');
}

// The transport.
const stopAll = document.querySelector<HTMLButtonElement>('[data-action="stop-all"]')!;
const master = document.querySelector<HTMLElement>('#dap-master')!;
const shareOut = document.querySelector<HTMLOutputElement>('#dap-share')!, shareText = shareOut.querySelector('span')!;
const buffer = document.querySelector<HTMLSelectElement>('#dap-buffer')!;
// the chosen buffer stays across visits
const storedBuffer = localStorage.getItem('dap-buffer');
if (storedBuffer && BUFFERS.includes(Number(storedBuffer) as (typeof BUFFERS)[number])) buffer.value = storedBuffer;
/** The session's load since it started, one sample per animation frame, and the worst BUFFER so far (site/share.ts). */
let loads: Load[] = [], peak: Share | null = null;
// a new BUFFER length starts a new peak
buffer.addEventListener('change', () => { localStorage.setItem('dap-buffer', buffer.value); peak = null; });
document.querySelector('#dap-volume')!.closest('.knob')!.addEventListener('knob-change', (e) => setVolume((e as CustomEvent).detail.value));
bindTempoKnob(document.querySelector('#dap-tempo')!.closest('.knob')!);
bindSearch();
// Stop ends whatever plays; it is disabled while nothing does.
stopAll.addEventListener('click', () => end());
onSession((s) => {
  current?.sessionChanged(s);
  stopAll.disabled = !s;
  if (!s) shadcn().tacho.value(master, -60);
  loads = [];
  peak = null;
});

/** Records `seconds` of what the page plays (the master after the guard, mixed to mono) with the frames at which an
 * on/off switch changed, counted from the recording's start to within a render quantum. */
async function record(seconds: number): Promise<{ samples: number[]; switches: number[] }> {
  const s = active();
  if (!s) return { samples: [], switches: [] };
  const bridge = await graphInput(s.graph.context, { channels: 1, frames: 1 << 18 });
  s.graph.analyser.connect(bridge.node);
  const switches: number[] = [], mark = () => switches.push(bridge.frames);
  document.addEventListener('change', mark);
  const reader = new RingReader(bridge.rings), want = Math.round(seconds * RATE), out = new Float32Array(want);
  try {
    for (let got = 0; got < want; ) {
      await new Promise((r) => setTimeout(r, 40));
      const block = reader.read()[0]!, n = Math.min(block.length, want - got);
      out.set(block.subarray(0, n), got);
      got += n;
    }
  } finally {
    document.removeEventListener('change', mark);
    s.graph.analyser.disconnect(bridge.node);
  }
  return { samples: Array.from(out), switches };
}

/** What the page exposes for make e2e: its cards, readiness, the session, the loudest output sample since the last
 * reset of `peak`, and a recorder of the output. */
/** The cards of modules that run on the main thread, each played by its own e2e section. */
const MAIN_THREAD = (k: string) => k.startsWith('recorders/') || k === 'modulators/midi_transformer';
const docs = { cards: [...views.keys()].filter((k) => k.includes('/') && !MAIN_THREAD(k)), recorders: [...views.keys()].filter((k) => k.startsWith('recorders/')), transformers: [...views.keys()].filter((k) => k === 'modulators/midi_transformer'), ready: false, isolated: liveReady(), session: null as string | null, peak: 0, record };
(globalThis as { __docs?: typeof docs }).__docs = docs;

// One animation loop at the screens' rate (ui/draw animate, 20 frames a second): the playing session draws its card
// and the output meter follows the master.
const level = new Float32Array(2048);
animate(() => {
  const s = active();
  if (s) {
    try { s.tick?.(); for (const view of s.graph.views) view(); } catch (e) { log('tick failed', { card: s.card, error: (e as Error).message }); }
    s.graph.analyser.getFloatTimeDomainData(level);
    let peak = 0;
    for (const v of level) peak = Math.max(peak, Math.abs(v));
    shadcn().tacho.value(master, Math.max(-60, 20 * Math.log10(peak + 1e-9)));
    docs.peak = Math.max(docs.peak, peak);
  }
  // PEAK SHARE: the worst BUFFER of the modules' processing so far, live from their counters, offline from the render.
  const windowMs = Number(buffer.value) || DEFAULT_BUFFER;
  if (s?.mode === 'offline' && s.graph.rendered) peak = renderShare(s.graph.rendered, windowMs, RATE);
  else if (s?.graph.meters.length) {
    const now = s.graph.meters.map((m) => m());
    loads.push({ ms: now.reduce((a, m) => a + m.ms, 0), frames: Math.max(...now.map((m) => m.frames)) });
    trim(loads, RATE);
    peak = holdPeak(peak, windowShare(loads, windowMs, RATE));
  }
  const text = peak ? formatShare(peak) : '-';
  if (shareText.textContent !== text) shareText.textContent = text;
  // The live chain's delay behind its input, while a session measures one, in the readout's data and title.
  const d = s?.delay?.() ?? null, delay = d === null ? '' : `${(d * 1000).toFixed(1)} ms`;
  if (shareOut.dataset.delay !== delay) {
    shareOut.dataset.delay = delay;
    shareOut.title = `${shareOut.title.split(' Live chain delay')[0]}${delay ? ` Live chain delay: ${delay} (ring buffers, the module's AudioWorklet and the loudness match stage, from the rings' frame counters; a module's own lookahead is not part of it).` : ''}`;
  }
  docs.session = s ? `${s.card}:${s.mode}` : null;
});

// Copy the install command.
for (const b of document.querySelectorAll<HTMLButtonElement>('[data-copy]'))
  b.addEventListener('click', async () => {
    const label = b.querySelector('[data-copy-label]')!;
    try { await navigator.clipboard.writeText(b.dataset.copy!); label.textContent = 'Copied'; } catch { label.textContent = 'Select and copy'; }
    setTimeout(() => (label.textContent = 'Copy'), 1600);
  });

// Light and dark.
const mode = document.querySelector<HTMLInputElement>('[data-site-mode]')!;
const stored = localStorage.getItem('dap-mode');
if (stored) document.documentElement.classList.toggle('dark', stored === 'dark');
mode.checked = document.documentElement.classList.contains('dark');
mode.addEventListener('change', () => {
  document.documentElement.classList.toggle('dark', mode.checked);
  localStorage.setItem('dap-mode', mode.checked ? 'dark' : 'light');
  resetPalette();
});

// Routes: #/ (top), #/<group> (a section), #/<group>/<module> (a card).
let showing: Promise<void> = Promise.resolve(), started = false;
// The link that started the navigation: the browser stays in view after its own links (Back, a section, a module),
// the brand link goes to the top. A click that navigates nowhere is replaced by the next or cleared by a commit.
let clicked: { href: string; inBrowser: boolean } | null = null;
document.addEventListener('click', (e) => {
  const a = (e.target as Element).closest?.<HTMLAnchorElement>('a[data-router-link]');
  if (a) clicked = { href: a.href, inBrowser: !!a.closest('#modules') };
}, true);
const modules = document.getElementById('modules')!;
// The hero's Try a module scrolls down to the browser, whatever view it shows (requested 2026-12-06); its href is the
// fallback without script, which the hash router would read as an unknown route.
document.querySelector('[data-scroll-modules]')?.addEventListener('click', (e) => {
  e.preventDefault();
  modules.scrollIntoView({ block: 'start', behavior: 'smooth' });
});
const router = createRouter({
  mode: 'hash',
  scroll: 'manual',
  routes: [{ id: 'top', path: '/' }, { id: 'group', path: '/:group' }, { id: 'module', path: '/:group/:name' }, { id: 'missing', path: '*' }],
  prepare({ to }) {
    return {
      commit() {
        const key = to.routeId === 'module' ? `${to.params.group}/${to.params.name}` : to.routeId === 'group' ? to.params.group! : '';
        // the browser comes into view on a section or a module, and on its own Back; the brand link goes to the top
        const inBrowser = clicked?.href === to.href && clicked.inBrowser;
        clicked = null;
        showing = show(key, inBrowser);
        if (key !== '' || inBrowser) modules.scrollIntoView({ block: 'start' });
        else if (started) window.scrollTo({ top: 0 });
      },
    };
  },
});
router.attachLinks(document);
await router.start();
await showing;
started = true;
// The hero's rig (site/rig): its editor and windows; it plays only on its Play button.
mountRig(document.querySelector<HTMLElement>('#dap-rig')!, document.querySelector<HTMLElement>('#dap-desktop')!, icons);
docs.ready = true;
log('docs ready', { cards: docs.cards.length, isolated: liveReady() });
