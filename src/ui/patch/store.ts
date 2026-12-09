/** Saved patches (plans/2026-12-09_02-10_patch-components-param-cables.md R5, requested 2026-12-09): one patch file
 * (format.ts) per name, in the browser's origin private file system through defuss-storage, or in any storage
 * adapter of it (memory in tests, a folder on disk). Saving under a name that exists replaces that patch.
 * A file's name is the patch name made portable (defuss-storage takes lowercase letters, digits, dots, hyphens and
 * underscores) plus a hash of the exact name, so "Rig" and "rig" are two patches; the name itself is read from the
 * file. A save writes the file in place (the adapters have no rename), so one that fails partway, out of quota say, leaves
 * that name's file unreadable: the list leaves it out and the editor reports the failure; the patch in the editor stays.
 * Why defuss-storage's directory adapter on an OPFS folder rather than its OPFS adapter: the OPFS adapter needs a
 * dedicated worker (synchronous access handles), the directory adapter runs on the page's thread, and a patch is a few
 * kilobytes written on a click.
 * VERIFIED: tests/ui/patch-store.test.ts (on defuss-storage's memory adapter); e2e/docs.ts saves and opens a patch in
 * the browser's OPFS. */
import type { StorageAdapter } from 'defuss-storage';
import { createDirectoryStorage } from 'defuss-storage/directory';
import { patchName, readPatch, writePatch, type PatchFile } from './format.ts';
import type { PatchDoc } from './model.ts';

export interface SavedPatch {
  name: string;
  saved: Date;
}

export interface PatchStore {
  /** The saved patches, newest first. A file that is not a readable patch is left out. */
  list(): Promise<SavedPatch[]>;
  /** Saves `doc` under `name`, replacing a patch of that name. */
  save(name: string, doc: PatchDoc): Promise<PatchFile>;
  /** The patch saved under `name`; rejects for one that is not there. */
  open(name: string): Promise<PatchFile>;
  /** Removes the patch saved under `name`; false if there was none. */
  remove(name: string): Promise<boolean>;
}

const EXT = '.dson';

/** 32-bit FNV-1a of a name's UTF-16 code units, as 8 hex digits. */
function hash(name: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < name.length; i++) h = Math.imul(h ^ name.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, '0');
}

/** The file a patch name is saved in: a readable stem of at most 40 characters, the name's hash, the extension. */
export function fileName(name: string): string {
  const n = patchName(name), stem = n.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'patch';
  return `${stem}-${hash(n)}${EXT}`;
}

const encoder = new TextEncoder(), decoder = new TextDecoder();

/** Saved patches in any defuss-storage adapter. */
export function patchStore(storage: StorageAdapter): PatchStore {
  const read = async (file: string): Promise<PatchFile> => {
    const f = await storage.open(file, { readOnly: true });
    try { return readPatch(decoder.decode(await f.readExactly(0, await f.size()))); } finally { await f.close(); }
  };
  return {
    async list() {
      const files = (await storage.list()).filter((f) => f.endsWith(EXT));
      const found = await Promise.all(files.map((f) => read(f).then((p) => ({ name: p.name, saved: p.saved }), () => null)));
      return found.filter((p): p is SavedPatch => p !== null).sort((a, b) => b.saved.getTime() - a.saved.getTime());
    },
    async save(name, doc) {
      const text = writePatch(name, doc), bytes = encoder.encode(text), f = await storage.open(fileName(name), { create: true });
      try {
        await f.truncate(0);
        await f.write(0, bytes);
        await f.flush();
      } finally { await f.close(); }
      return readPatch(text);
    },
    open: (name) => read(fileName(name)),
    remove: (name) => storage.remove(fileName(name)),
  };
}

/** Saved patches in the browser's origin private file system, in folder `folder`. Rejects where the browser offers
 * none (some private windows): an app can still export and import files. */
export async function opfsPatches(folder = 'defuss-patches'): Promise<PatchStore> {
  if (!navigator.storage?.getDirectory) throw new Error('this browser keeps no files for pages (no origin private file system)');
  const root = await navigator.storage.getDirectory(), dir = await root.getDirectoryHandle(folder, { create: true });
  return patchStore(await createDirectoryStorage(dir as never, { name: `defuss-patches:${folder}` }));
}
