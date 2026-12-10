/** Saved patches (src/ui/patch/store.ts, requested 2026-12-09: named, saved, opened), on defuss-storage's memory
 * adapter, the same interface as its OPFS directory adapter, and on its folder adapter on disk; revisions that keep
 * the last readable one (plans/01-existing-processors-20261210-bfd26955.md A3, State and assets). */
import { describe, expect, test } from 'bun:test';
import { chmod, mkdtemp, rm } from 'node:fs/promises';
import { createMemoryStorage, type StorageAdapter } from 'defuss-storage';
import { createFileStorage } from 'defuss-storage/node';
import { writePatch } from '../../src/ui/patch/format.ts';
import { fileName, patchKey, patchStore } from '../../src/ui/patch/store.ts';
import { INPUT, INPUT_PORTS, OUTPUT, OUTPUT_PORTS, patchNode, type PatchDoc } from '../../src/ui/patch/model.ts';

const doc = (title: string): PatchDoc => ({
  schemaVersion: 1, id: 'p', title, groups: [],
  nodes: [patchNode('input', INPUT, 'Input', 0, 0, INPUT_PORTS), patchNode('output', OUTPUT, 'Output', 200, 0, OUTPUT_PORTS)],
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

describe('patch store revisions', () => {
  const put = async (storage: StorageAdapter, file: string, text: string) => {
    const f = await storage.open(file, { create: true });
    await f.write(0, new TextEncoder().encode(text));
    await f.close();
  };
  test('a save writes a content-named file and then a numbered head; the next save leaves only its own two', async () => {
    const storage = createMemoryStorage(), store = patchStore(storage), key = patchKey('Rig');
    // the file's name holds the hash of the text, whose save date varies, so files are matched by pattern, not order
    const split = async () => {
      const all = await storage.list();
      return { all, heads: all.filter((f) => f.endsWith('.head')), payloads: all.filter((f) => new RegExp(`^${key}\\.[0-9a-f]{16}\\.dson$`).test(f)) };
    };
    await store.save('Rig', doc('one'));
    const first = await split();
    expect(first.all).toHaveLength(2);
    expect(first.heads).toEqual([`${key}.1.head`]);
    expect(first.payloads).toHaveLength(1);
    await store.save('Rig', doc('two'));
    const second = await split();
    expect(second.all).toHaveLength(2);
    expect(second.heads).toEqual([`${key}.2.head`]);
    expect(second.payloads).toHaveLength(1);
    expect(second.payloads[0]).not.toBe(first.payloads[0]);
    expect((await store.open('Rig')).doc.title).toBe('two');
  });

  test('a patch saved in the layout before revisions opens and lists, and its next save replaces that file', async () => {
    const storage = createMemoryStorage(), store = patchStore(storage);
    await put(storage, fileName('Old rig'), writePatch('Old rig', doc('legacy'), new Date('2026-12-01T10:00:00Z')));
    expect(await store.list()).toEqual([{ name: 'Old rig', saved: new Date('2026-12-01T10:00:00Z') }]);
    expect((await store.open('Old rig')).doc.title).toBe('legacy');
    await store.save('Old rig', doc('new'));
    expect(await storage.list()).not.toContain(fileName('Old rig'));
    expect((await store.open('Old rig')).doc.title).toBe('new');
  });

  test('what a failed save leaves (a torn head, a head naming a torn file) is skipped: the last revision opens', async () => {
    const storage = createMemoryStorage(), store = patchStore(storage), key = patchKey('Rig');
    await store.save('Rig', doc('kept'));
    await put(storage, `${key}.7.head`, `${key}.00000000000000`); // cut off mid-name
    expect((await store.open('Rig')).doc.title).toBe('kept');
    await put(storage, `${key}.0123456789abcdef.dson`, writePatch('Rig', doc('torn')).slice(0, 40));
    await put(storage, `${key}.8.head`, `${key}.0123456789abcdef.dson`);
    expect((await store.open('Rig')).doc.title).toBe('kept');
    expect((await store.list()).map((p) => p.name)).toEqual(['Rig']);
    await store.save('Rig', doc('next')); // numbered past the torn heads, which it removes
    const left = await storage.list();
    expect(left).toHaveLength(2);
    expect(left.filter((f) => f.endsWith('.head'))).toEqual([`${key}.9.head`]);
    expect((await store.open('Rig')).doc.title).toBe('next');
  });

  test.skipIf(process.getuid?.() === 0)('on disk, a save into a folder that refuses new files fails and the name opens its last revision', async () => {
    const dir = await mkdtemp(`${process.cwd()}/tmp/patch-store-`);
    try {
      const store = patchStore(await createFileStorage(dir));
      await store.save('Rig', doc('kept'));
      await chmod(dir, 0o555);
      try { await expect(store.save('Rig', doc('lost'))).rejects.toThrow(); } finally { await chmod(dir, 0o755); }
      expect((await store.open('Rig')).doc.title).toBe('kept');
      expect((await store.list()).map((p) => p.name)).toEqual(['Rig']);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
});
