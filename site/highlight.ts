/** Syntax highlighting of the cards' import lines with Shiki (requested 2026-12-06), at build time: the page gets
 * spans whose colours are CSS variables of a light and a dark theme (site.css picks one per theme), and loads no
 * highlighter. VERIFIED: tests/site/catalog.test.ts finds the keyword `import` in a span with both theme colours. */
import { createHighlighter } from 'shiki';

/** A function that turns a line of TypeScript into highlighted spans, without the pre and code elements. */
export async function highlighter(): Promise<(code: string) => string> {
  const h = await createHighlighter({ themes: ['github-light', 'github-dark'], langs: ['typescript'] });
  return (code) => h.codeToHtml(code, { lang: 'typescript', themes: { light: 'github-light', dark: 'github-dark' }, defaultColor: false, structure: 'inline' });
}
