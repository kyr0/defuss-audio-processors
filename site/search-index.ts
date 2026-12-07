/** The search worker's lexical index (site/search-worker.ts), apart from the worker so tests build it directly.
 * VERIFIED: tests/site/search.test.ts queries it over the built corpus. */
import { LexicalSearch } from 'defuss-lexicalsearch';
import en from 'defuss-lexicalsearch/en';
import type { SearchDoc } from './search-docs.ts';

/** A lexical index of the corpus: the title weighed highest, then the parameters, then the sentence. */
export function lexicalIndex(docs: readonly SearchDoc[]): LexicalSearch {
  const index = new LexicalSearch({ fields: { title: { analyzer: en, weight: 3 }, section: { analyzer: en, weight: 1 }, params: { analyzer: en, weight: 1.5 }, text: { analyzer: en, weight: 1 } } });
  index.addAll(docs.map((d) => ({ id: d.id, fields: { title: d.title.replace(/_/g, ' '), section: d.section, params: d.params, text: d.text } })));
  return index;
}

export const LIMIT = 12;
