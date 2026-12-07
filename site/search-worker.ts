/** The page's search (requested 2026-12-07: defuss-search "with the small configuration (hybrid search)", lexical
 * semantic tiny, for natural-language queries): a Web Worker, so indexing and the model never stall the audio
 * controls. It answers lexically (BM25 over docs/search.json, defuss-lexicalsearch's English analyzer) as soon as the
 * corpus is in, and switches to defuss-search's lexical-semantic-tiny strategy once its model is loaded: BM25 fused
 * with a MaxSim scan over the documents' MoEdernColBERT 1.5M token vectors.
 * Why tiny rather than lexical-semantic: it needs one 2.28 MB model, not the 28.81 MB Winzling embedder, and the corpus
 * is under a hundred short documents, so the token scan is small; why in the browser rather than at build time: the
 * documents encode in about a second there, and the build stays offline.
 * Downloads, only once the search opens (a page that never searches loads none of it): the model from Hugging Face,
 * pinned and SHA-256 checked by defuss-vectorsearch, and ONNX Runtime Web's WASM from jsDelivr at the installed
 * version, as defuss-search's own website does, so the site does not carry its 26.8 MB; both answer cross-origin
 * requests with CORS, which the page's cross-origin isolation requires. The queries never leave the browser.
 * VERIFIED: tests/site/search.test.ts runs the lexical index (site/search-index.ts) over the built corpus; the
 * semantic path's run in Chromium is recorded in site/search.ts. */
import type { LexicalSearch } from 'defuss-lexicalsearch';
import type { HybridSearch } from 'defuss-search';
import { createLexicalOnlySearch, createLexicalSemanticTinySearch } from 'defuss-search/strategies';
import { semanticText, type SearchDoc } from './search-docs.ts';
import { LIMIT, lexicalIndex } from './search-index.ts';

/** onnxruntime-web's version, set by the build (scripts/build-docs.ts) from node_modules. */
declare const ORT_VERSION: string;

export type Request =
  | { type: 'init'; corpus: string; brotli: string }
  | { type: 'semantic' }
  | { type: 'query'; id: number; text: string };
export type Reply =
  | { type: 'ready'; mode: 'lexical' | 'semantic'; ms: number }
  | { type: 'hits'; id: number; ids: string[]; mode: 'lexical' | 'semantic' }
  | { type: 'error'; message: string };

{
  let docs: SearchDoc[] = [], index: LexicalSearch | null = null, search: HybridSearch | null = null;
  let mode: 'lexical' | 'semantic' = 'lexical', loading: Promise<void> | null = null;
  let indexed: Promise<void> | null = null, brotli = '';
  const post = (r: Reply) => postMessage(r);
  // the semantic model builds on the lexical index, so a 'semantic' that comes first waits for 'init'
  let begun: () => void;
  const initialized = new Promise<void>((r) => { begun = r; });
  self.onmessage = async ({ data }: MessageEvent<Request>) => {
    try {
      if (data.type === 'init') {
        brotli = data.brotli;
        indexed ??= (async () => {
          const t0 = performance.now();
          docs = await (await fetch(data.corpus)).json();
          index = lexicalIndex(docs);
          search = createLexicalOnlySearch(index);
          post({ type: 'ready', mode, ms: performance.now() - t0 });
        })();
        begun!();
        await indexed;
      } else if (data.type === 'semantic') {
        loading ??= (async () => {
          await initialized;
          await indexed;
          const t0 = performance.now();
          const { createColbertReranker } = await import('defuss-vectorsearch/browser.js');
          const colbert = createColbertReranker({
            model: '1.5m', truncate: true, numThreads: 1, brotliWasm: brotli,
            wasmPaths: `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/`,
          });
          search = await createLexicalSemanticTinySearch(index!, { documents: docs.map((d) => ({ id: d.id, text: semanticText(d) })), colbert });
          mode = 'semantic';
          post({ type: 'ready', mode, ms: performance.now() - t0 });
        })().catch((e) => { loading = null; post({ type: 'error', message: (e as Error).message }); });
      } else if (data.type === 'query') {
        await indexed;
        const text = data.text.trim();
        const hits = text && search ? await search.search(text, { limit: LIMIT }) : [];
        post({ type: 'hits', id: data.id, ids: hits.map((h) => h.id), mode });
      }
    } catch (e) {
      post({ type: 'error', message: (e as Error).message });
    }
  };
}
