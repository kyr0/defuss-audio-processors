/** Saved patches (src/ui/patch/store.ts, requested 2026-12-09: named, saved, opened), on defuss-storage's memory
 * adapter, the same interface as its OPFS directory adapter. */
import { describe, expect, test } from 'bun:test';
import { createMemoryStorage } from 'defuss-storage';
import { fileName, patchStore } from '../../src/ui/patch/store.ts';
import { INPUT, INPUT_PORTS, OUTPUT, OUTPUT_PORTS, patchNode, type PatchDoc } from '../../src/ui/patch/model.ts';

const doc = (title: string): PatchDoc => ({
  schemaVersion: 1, id: 'p', title, groups: [],
  nodes: [patchNode('input', INPUT, 'Input', 0, 0, INPUT_PORTS, {}, true), patchNode('output', OUTPUT, 'Output', 200, 0, OUTPUT_PORTS, {}, true)],
  edges: [],
});

describe('patch store', () => {
  test('save, list newest first, open, replace and remove by name', async () => {
    const store = patchStore(createMemoryStorage());
    await store.save('Clean', doc('one'));
    await new Promise((r) => setTimeout(r, 5));
    await store.save('Crunch', doc('two'));
    expect((await store.list()).map((p) => p.name)).toEqual(['Crunch', 'Clean']);
    expect((await store.open('Clean')).doc.title).toBe('one');
    await store.save('Clean', doc('three'));
    expect((await store.open('Clean')).doc.title).toBe('three');
    expect((await store.list()).length).toBe(2);
    expect(await store.remove('Clean')).toBe(true);
    expect(await store.remove('Clean')).toBe(false);
    await expect(store.open('Clean')).rejects.toThrow();
    expect((await store.list()).map((p) => p.name)).toEqual(['Crunch']);
  });

  test('names differing in case or symbols are separate files with portable names', () => {
    expect(fileName('Rig')).not.toBe(fileName('rig'));
    expect(fileName('Ünïcode rig / 2!')).toMatch(/^[a-z0-9-]+-[0-9a-f]{8}\.dson$/);
    expect(fileName('!!!')).toMatch(/^patch-[0-9a-f]{8}\.dson$/);
  });

  test('a file that is not a patch is left out of the list', async () => {
    const storage = createMemoryStorage(), store = patchStore(storage);
    await store.save('Good', doc('x'));
    const f = await storage.open('junk-00000000.dson', { create: true });
    await f.write(0, new TextEncoder().encode('not a patch'));
    await f.close();
    expect((await store.list()).map((p) => p.name)).toEqual(['Good']);
  });
});
