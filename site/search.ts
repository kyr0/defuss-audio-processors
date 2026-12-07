/** The header's search (requested 2026-12-07): a search field left of the section links that widens on focus
 * (defuss-shadcn's search box, `data-variant="expand"`), and the ⌘K command palette (defuss-shadcn's command,
 * `data-filter="none"`), which shows the ranked results of the search worker (site/search-worker.ts). Typing in the
 * field opens the palette with what was typed, so both lead to one list.
 * The worker starts when the field takes focus or the palette opens, and loads its semantic model when the palette
 * opens; until then, and if the model cannot load, the results are lexical, and the palette says which it shows.
 * `?models=off` in the page's address keeps the search lexical and downloads nothing (e2e/docs.ts uses it, so the
 * tests never reach Hugging Face or jsDelivr).
 * VERIFIED: e2e/docs.ts checks that ⌘K opens the palette, a query lists the module, and choosing it opens its card. */
import type { Reply, Request } from './search-worker.ts';
import type { SearchDoc } from './search-docs.ts';

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** One result row: the picture, the name, the section and the start of the sentence. */
export function itemMarkup(d: SearchDoc): string {
  const sentence = d.text.length > 110 ? `${d.text.slice(0, 107).replace(/\s+\S*$/, '')}…` : d.text;
  return `<button class="command-item dap-search-item" type="button" data-href="#/${esc(d.id)}">${d.icon}<span class="dap-search-text"><b>${esc(d.title)}</b><small>${esc(d.section || 'Section')} · ${esc(sentence)}</small></span></button>`;
}

/** The list for the ids in order: the sections first while nothing is typed. */
export function listMarkup(ids: readonly string[], docs: ReadonlyMap<string, SearchDoc>, query: string): string {
  const found = ids.map((id) => docs.get(id)).filter((d): d is SearchDoc => !!d);
  if (!query.trim()) {
    const sections = [...docs.values()].filter((d) => !d.section);
    return `<div class="command-group"><p class="command-group-heading">Sections</p>${sections.map(itemMarkup).join('')}</div>`;
  }
  return found.length ? `<div class="command-group"><p class="command-group-heading">Results</p>${found.map(itemMarkup).join('')}</div>` : '';
}

export function bindSearch(): void {
  const dialog = document.querySelector<HTMLDialogElement>('#dap-command'), field = document.querySelector<HTMLInputElement>('#dap-search');
  if (!dialog || !field) return;
  const input = dialog.querySelector<HTMLInputElement>('.command-input')!, list = dialog.querySelector<HTMLElement>('.command-list')!;
  const note = dialog.querySelector<HTMLElement>('[data-search-mode]')!;
  const corpus = new URL('./search.json', location.href).href, brotli = new URL('./vendor/brotli/decompressor.wasm', location.href).href;
  const models = new URLSearchParams(location.search).get('models') !== 'off';
  let worker: Worker | null = null, docs = new Map<string, SearchDoc>(), asked = 0, timer = 0, semantic = !models;
  const say = (text: string) => { note.textContent = text; };
  const send = (r: Request) => worker?.postMessage(r);
  const query = () => { clearTimeout(timer); timer = setTimeout(() => send({ type: 'query', id: ++asked, text: input.value }), 60) as unknown as number; };
  const render = (ids: readonly string[]) => { list.innerHTML = listMarkup(ids, docs, input.value); };
  const start = () => {
    if (worker) return;
    worker = new Worker(new URL('./search-worker.js', location.href), { type: 'module' });
    say('Loading the index…');
    void fetch(corpus).then((r) => r.json()).then((all: SearchDoc[]) => { docs = new Map(all.map((d) => [d.id, d])); render([]); query(); });
    worker.onmessage = ({ data }: MessageEvent<Reply>) => {
      if (data.type === 'ready') {
        say(data.mode === 'semantic' ? 'Hybrid search: words and meaning (BM25 with MoEdernColBERT 1.5M), on this device'
          : models ? 'Searching words (BM25); loading the meaning model…' : 'Searching words (BM25); models off');
        query();
      } else if (data.type === 'hits') {
        if (data.id === asked) render(data.ids);
      } else say(`Searching words only: the meaning model did not load (${data.message})`);
    };
    send({ type: 'init', corpus, brotli });
  };
  const open = () => {
    start();
    if (!semantic) { semantic = true; send({ type: 'semantic' }); }
    if (!dialog.open) dialog.showModal();
    input.focus();
  };
  // the palette opens on ⌘K (the component's own shortcut) or from the field: start the search either way
  new MutationObserver(() => { if (dialog.open) open(); }).observe(dialog, { attributes: true, attributeFilter: ['open'] });
  input.addEventListener('input', query);
  field.addEventListener('focus', start);
  field.addEventListener('input', () => {
    const typed = field.value;
    field.value = '';
    open();
    input.value = typed;
    input.setSelectionRange(typed.length, typed.length);
    query();
  });
  field.form?.addEventListener('submit', (e) => { e.preventDefault(); open(); });
  // a result opens its card or section; the palette closes itself on an item
  list.addEventListener('click', (e) => {
    const item = (e.target as Element).closest<HTMLElement>('[data-href]');
    if (item) location.hash = item.dataset.href!;
  });
}
