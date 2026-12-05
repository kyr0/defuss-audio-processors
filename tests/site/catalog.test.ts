// The docs site's contract with the package (requested 2026-12-05): every module can be tested live and offline, so
// every export gets one card with both buttons, and every parameter a card shows has a control bound to it.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { catalog, controls, renderCard, renderSections } from '../../site/catalog.ts';

const root = join(import.meta.dir, '../..');
const cards = await catalog(root, (path) => import(join(root, 'src', `${path}.ts`)));
const exports = Object.keys(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).exports).filter((k) => k !== '.' && k !== './worklet');

describe('docs catalog', () => {
  test('one card per package export, each with Live and Render', () => {
    expect(cards.map((c) => `./${c.path}`).sort()).toEqual(exports.sort());
    for (const card of cards) {
      const html = renderCard(card);
      expect(html).toContain('data-action="live"');
      expect(html).toContain('data-action="offline"');
    }
  });

  test('every shown parameter of a processor has a control or an event button', () => {
    for (const card of cards.filter((c) => c.processor)) {
      const { rack, events } = controls(card);
      const bound = new Set([...`${rack}${events}`.matchAll(/data-(?:param|event)="([^"]+)"/g)].map((m) => m[1]));
      const hidden = card.processor!.spec.name === 'synth_lfo' ? /^custom/ : /^$/;
      for (const p of card.processor!.spec.params) if (!hidden.test(p.name)) expect(`${card.path}.${p.name}: ${bound.has(p.name)}`).toBe(`${card.path}.${p.name}: true`);
    }
  });

  test('a knob starts inside its parameter range', () => {
    for (const card of cards.filter((c) => c.processor)) {
      for (const [, name, min, max, value] of controls(card).rack.matchAll(/data-param="([^"]+)" min="([^"]+)" max="([^"]+)" step="[^"]+" value="([^"]+)"/g))
        expect(`${card.path}.${name} ${Number(value) >= Number(min) && Number(value) <= Number(max)}`).toBe(`${card.path}.${name} true`);
    }
  });

  test('the sections link every card by its route', () => {
    const { sections } = renderSections(cards);
    for (const card of cards) expect(sections).toContain(`href="#/${card.path}"`);
  });
});
