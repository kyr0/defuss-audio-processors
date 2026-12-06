/** The docs page's entry: wires every card, the transport (input, volume, output meter, the live chain's processing
 * delay, stop), the light/dark switch, and the routes. Routes are hash URLs (#/effects/reverb), so any static host
 * serves every one: a route scrolls to its section or card. VERIFIED: e2e/docs.ts opens the page from a header-less static server, waits for
 * __docs.ready, and drives every card through these listeners. */
import { createRouter } from 'defuss-dom-router';
import { ArrowRight, Copy, Cpu, Download, Code, Moon, Radio, Square, Sun, Zap, createIcons } from 'lucide';
import { graphInput } from 'defuss-audio-processors';
import { active, end, liveReady, onSession, RATE, RingReader, type Input } from './audio.ts';
import { query, selection, setVolume, shadcn, type Card } from './card.ts';
import { resetPalette } from './draw.ts';
import { ProcessorCard } from './processor-card.ts';
import { ToolCard } from './tool-card.ts';

const log = (msg: string, kv: Record<string, unknown> = {}) =>
  console.info(`${new Date().toISOString()} INFO ${msg}`, ...Object.entries(kv).map(([k, v]) => `${k}=${v}`));

createIcons({ icons: { ArrowRight, Copy, Cpu, Download, Code, Moon, Radio, Square, Sun, Zap } });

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
const stopAll = document.querySelector<HTMLButtonElement>('[data-action="stop-all"]')!;
const master = document.querySelector<HTMLElement>('#dap-master')!;
const delay = document.querySelector<HTMLElement>('#dap-delay span')!;
sourceSelect.addEventListener('change', () => {
  selection.input = sourceSelect.value as Input;
  const s = active();
  const card = s ? byPath.get(s.card) : undefined;
  if (card?.followsPage()) void card.toggle(s!.mode as 'live' | 'offline', true);
});
document.querySelector('#dap-volume')!.closest('.knob')!.addEventListener('knob-change', (e) => setVolume((e as CustomEvent).detail.value));
// Stop ends whatever plays; it is disabled while nothing does.
stopAll.addEventListener('click', () => end());
onSession((s) => {
  for (const c of cards) c.sessionChanged(s);
  stopAll.disabled = !s;
  if (!s) shadcn().tacho.value(master, -60);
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
const docs = { cards: cards.map((c) => c.path), ready: false, isolated: liveReady(), session: null as string | null, peak: 0, record };
(globalThis as { __docs?: typeof docs }).__docs = docs;

// One animation loop: the playing session draws its card and the output meter follows the master.
const level = new Float32Array(2048);
const frame = () => {
  const s = active();
  if (s) {
    try { s.tick?.(); for (const view of s.graph.views) view(); } catch (e) { log('tick failed', { card: s.card, error: (e as Error).message }); }
    s.graph.analyser.getFloatTimeDomainData(level);
    let peak = 0;
    for (const v of level) peak = Math.max(peak, Math.abs(v));
    shadcn().tacho.value(master, Math.max(-60, 20 * Math.log10(peak + 1e-9)));
    docs.peak = Math.max(docs.peak, peak);
  }
  // The live chain's delay behind its input, while a session measures one.
  const d = s?.delay?.() ?? null, text = d === null ? '-' : `${(d * 1000).toFixed(1)} ms`;
  if (delay.textContent !== text) delay.textContent = text;
  docs.session = s ? `${s.card}:${s.mode}` : null;
  requestAnimationFrame(frame);
};
requestAnimationFrame(frame);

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
