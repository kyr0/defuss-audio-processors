/** The search corpus (requested 2026-12-07: "add defuss-search and index with the small configuration"): one document
 * per card and per section, written by the docs build to docs/search.json, which the search worker
 * (site/search-worker.ts) indexes. A document's text is what the page says about it: the card's name, its section,
 * its sentence and its parameters' names, so a query matches the words a reader sees, and the semantic model reads
 * the same sentence a reader does.
 * Why a corpus at build time rather than reading the page: the cards wait in templates until opened, and the build has
 * the specs and doc comments at hand. VERIFIED: tests/site/search.test.ts builds it from the catalog and checks it. */
import type { Card } from './catalog.ts';

export interface SearchDoc {
  /** The route: a card's path ("effects/exciter") or a section's id ("effects"). */
  id: string;
  title: string;
  /** The section's title; empty for a section itself. */
  section: string;
  /** The card's sentence, or the section's blurb. */
  text: string;
  /** Parameter names, words apart: "low frequency high frequency". */
  params: string;
  /** The card's or section's icon, an SVG string. */
  icon: string;
}

/** camelCase and snake_case into words: "lowFrequency" -> "low frequency". */
export const words = (name: string): string => name.replace(/_/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();

export function searchDocuments(cards: readonly Card[], groups: readonly { id: string; title: string; blurb: string }[],
  icons: { module: (path: string) => string; section: (id: string) => string }): SearchDoc[] {
  const title = new Map(groups.map((g) => [g.id, g.title]));
  return [
    ...groups.map((g) => ({ id: g.id, title: g.title, section: '', text: g.blurb, params: '', icon: icons.section(g.id) })),
    ...cards.map((c) => ({
      id: c.path, title: c.name, section: title.get(c.group) ?? c.group, text: c.description,
      params: [...new Set(c.processor?.spec.params.map((p) => words(p.name)) ?? [])].join(' '), icon: icons.module(c.path),
    })),
  ];
}

/** What the semantic model reads of a document: its name, section and sentence. */
export const semanticText = (d: SearchDoc): string => `${words(d.title)}${d.section ? ` (${d.section})` : ''}: ${d.text}`;
