import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { createLexicalOnlySearch } from 'defuss-search/strategies';
import { catalog, GROUPS } from '../../site/catalog.ts';
import { searchDocuments, semanticText, words } from '../../site/search-docs.ts';
import { LIMIT, lexicalIndex } from '../../site/search-index.ts';
import { itemMarkup, listMarkup } from '../../site/search.ts';

const root = join(import.meta.dir, '../..');
const cards = await catalog(root, (path) => import(join(root, 'src', `${path}.ts`)));
const docs = searchDocuments(cards, GROUPS, { module: (p) => `<svg data-m="${p}"></svg>`, section: (id) => `<svg data-s="${id}"></svg>` });
const search = createLexicalOnlySearch(lexicalIndex(docs));
const top = async (q: string) => (await search.search(q, { limit: LIMIT })).map((h) => h.id);

// Requested 2026-12-07: the header's search and ⌘K palette find modules with defuss-search over the page's own words.
describe('the site search', () => {
  test('the corpus holds every card and every section once, with its sentence, parameters and picture', () => {
    expect(docs.length).toBe(cards.length + GROUPS.length);
    expect(new Set(docs.map((d) => d.id)).size).toBe(docs.length);
    const tape = docs.find((d) => d.id === 'effects/tape_stop')!;
    expect([tape.title, tape.section, tape.icon]).toEqual(['tape_stop', 'Effects', '<svg data-m="effects/tape_stop"></svg>']);
    expect(tape.params).toContain('stop time');
    expect(docs.find((d) => d.id === 'effects')!.section).toBe('');
    expect(words('lowFrequency')).toBe('low frequency');
    expect(semanticText(tape).startsWith('tape stop (Effects): ')).toBe(true);
  });

  test('a module\'s name, its parameters or its sentence find it lexically', async () => {
    expect((await top('reverb'))[0]).toBe('effects/reverb');
    expect((await top('tape stop'))[0]).toBe('effects/tape_stop');
    expect((await top('sidechain')).slice(0, 2)).toContain('effects/sidechain_compressor');
    expect((await top('mixer'))[0]).toBe('utilities/mixer');
    expect((await top('key detect'))[0]).toBe('analysis/key_detect');
    expect(await top('cutoff')).toContain('filters/svf_filter'); // a parameter
  });

  test('the list shows the sections while nothing is typed, else the hits in order, escaped', () => {
    const map = new Map(docs.map((d) => [d.id, d]));
    expect([...listMarkup([], map, '').matchAll(/data-href="#\/([^"]+)"/g)].map((m) => m[1])).toEqual(GROUPS.map((g) => g.id));
    expect([...listMarkup(['utilities/mixer', 'nope', 'effects/reverb'], map, 'mix').matchAll(/data-href="#\/([^"]+)"/g)].map((m) => m[1])).toEqual(['utilities/mixer', 'effects/reverb']);
    expect(listMarkup(['nope'], map, 'x')).toBe('');
    expect(itemMarkup({ id: 'a/b', title: '<x>', section: 'S', text: 'y', params: '', icon: '' })).toContain('<b>&lt;x&gt;</b>');
  });
});
