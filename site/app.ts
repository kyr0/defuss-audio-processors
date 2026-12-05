/** The docs page's entry: wires every card, the transport (input, dry playback, volume, output meter), the light/dark
 * switch, and the routes. Routes are hash URLs (#/effects/reverb), so any static host serves every one: a route scrolls
 * to its section or card. VERIFIED: e2e/docs.ts opens the page from a header-less static server, waits for
 * __docs.ready, and drives every card through these listeners. */
import { createRouter } from 'defuss-dom-router';
import { ArrowRight, Copy, Cpu, Download, Code, Moon, Play, Radio, Square, Sun, Zap, createIcons } from 'lucide';
import { active, begin, end, graph, liveReady, onSession, playing, recording, type Input, type RecordingName } from './audio.ts';
import { query, selection, setVolume, shadcn, type Card } from './card.ts';
import { resetPalette, spectrum } from './draw.ts';
import { ProcessorCard } from './processor-card.ts';
import { ToolCard } from './tool-card.ts';

const log = (msg: string, kv: Record<string, unknown> = {}) =>
  console.info(`${new Date().toISOString()} INFO ${msg}`, ...Object.entries(kv).map(([k, v]) => `${k}=${v}`));

createIcons({ icons: { ArrowRight, Copy, Cpu, Download, Code, Moon, Play, Radio, Square, Sun, Zap } });

// Knob readouts for MIDI-note parameters: the frequency, as the knob's unit says nothing about Hz.
shadcn().knob.format('note', (v) => {
  const f = 440 * 2 ** ((v - 69) / 12);
  return f >= 1000 ? `${(f / 1000).toFixed(2)} kHz` : `${f.toFixed(f < 100 ? 1 : 0)} Hz`;
});

const cards: Card[] = [...document.querySelectorAll<HTMLElement>('.dap-card')].map((el) =>
  el.dataset.inputs !== undefined ? new ProcessorCard(el) : new ToolCard(el));
const byPath = new Map(cards.map((c) => [c.path, c]));

// The transport.
const sourceSelect = document.querySelector<HTMLSelectElement>('#dap-source')!;
const dryButton = document.querySelector<HTMLButtonElement>('[data-action="dry"]')!;
const now = document.querySelector<HTMLElement>('[data-now]')!;
const master = document.querySelector<HTMLElement>('#dap-master')!;
sourceSelect.addEventListener('change', () => {
  selection.input = sourceSelect.value as Input;
  const s = active();
  if (s && s.mode !== 'dry') void byPath.get(s.card)?.toggle(s.mode, true);
  else if (s) end(s);
});
document.querySelector('#dap-volume')!.closest('.knob')!.addEventListener('knob-change', (e) => setVolume((e as CustomEvent).detail.value));
document.querySelector('[data-action="stop-all"]')!.addEventListener('click', () => end());
dryButton.addEventListener('click', async () => {
  if (active()?.mode === 'dry') return end();
  if (selection.input === 'mic') return;
  end();
  const g = await graph(), r = await recording(selection.input as RecordingName), p = playing(g, r.channels, true);
  const canvas = document.createElement('canvas');
  begin({ card: '', mode: 'dry', graph: g, stop: () => p.stop(), tick: () => spectrum(canvas, g.analyser) });
});

// Sources connect to the master inside the sessions; the dry player connects here.
onSession((s) => {
  for (const c of cards) c.sessionChanged(s);
  dryButton.setAttribute('aria-pressed', String(s?.mode === 'dry'));
  dryButton.querySelector('span')!.textContent = s?.mode === 'dry' ? 'Stop input' : 'Play input';
  now.textContent = s ? (s.mode === 'dry' ? `Playing the input: ${selection.input}.` : `${s.card}: ${s.mode}.`) : 'Nothing playing.';
  if (!s) shadcn().tacho.value(master, -60);
});

/** What the page exposes for make e2e: its cards, readiness, the session and the loudest output sample since the
 * last reset of `peak`. */
const docs = { cards: cards.map((c) => c.path), ready: false, isolated: liveReady(), session: null as string | null, peak: 0 };
(globalThis as { __docs?: typeof docs }).__docs = docs;

// One animation loop: the playing session draws its card and the output meter follows the master.
const level = new Float32Array(2048);
const frame = () => {
  const s = active();
  if (s) {
    try { s.tick?.(); } catch (e) { log('tick failed', { card: s.card, error: (e as Error).message }); }
    s.graph.analyser.getFloatTimeDomainData(level);
    let peak = 0;
    for (const v of level) peak = Math.max(peak, Math.abs(v));
    shadcn().tacho.value(master, Math.max(-60, 20 * Math.log10(peak + 1e-9)));
    docs.peak = Math.max(docs.peak, peak);
  }
  docs.session = s ? `${s.card}:${s.mode}` : null;
  requestAnimationFrame(frame);
};
requestAnimationFrame(frame);

// Live mode needs cross-origin isolation (coi.js arranges it on hosts without headers).
const badge = document.querySelector<HTMLElement>('[data-isolation]')!;
badge.dataset.state = liveReady() ? 'ready' : 'blocked';
badge.textContent = liveReady() ? 'live ready' : 'live needs isolation';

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
const router = createRouter({
  mode: 'hash',
  scroll: 'manual',
  routes: [{ id: 'top', path: '/' }, { id: 'group', path: '/:group' }, { id: 'module', path: '/:group/:name' }, { id: 'missing', path: '*' }],
  prepare({ to }) {
    return {
      commit() {
        const target = to.routeId === 'module' ? document.getElementById(`${to.params.group}-${to.params.name}`)
          : to.routeId === 'group' ? document.getElementById(to.params.group!) : null;
        if (!target) {
          window.scrollTo({ top: 0 });
          return;
        }
        target.scrollIntoView({ block: 'start' });
        if (target.classList.contains('dap-card')) {
          target.removeAttribute('data-focused');
          void target.offsetWidth;
          target.setAttribute('data-focused', '');
          document.title = `${target.dataset.name} · defuss-audio-processors`;
        }
      },
    };
  },
});
router.attachLinks(document);
await router.start();
for (const el of query('.dap-card')) el.setAttribute('data-ready', '');
docs.ready = true;
log('docs ready', { cards: cards.length, isolated: liveReady() });
