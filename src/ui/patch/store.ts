/** Saved patches (plans/2026-12-09_02-10_patch-components-param-cables.md R5, requested 2026-12-09): one patch file
 * (format.ts) per name, in the browser's origin private file system through defuss-storage, or in any storage
 * adapter of it (memory in tests, a folder on disk). Saving under a name that exists replaces that patch.
 * A name's files start with its key: the name made portable (defuss-storage takes lowercase letters, digits, dots,
 * hyphens and underscores) plus a hash of the exact name, so "Rig" and "rig" are two patches; the name itself is read
 * from the file.
 * Revisions (plans/01-existing-processors-20261210-bfd26955.md A3, State and assets): a save writes the patch file
 * under a new name, `<key>.<content hash>.dson`, then a small head file `<key>.<n>.head` that names it, n one past the
 * name's newest head; only then are the older heads and files removed. Reading takes the newest head whose file reads
 * as a patch. So a save that fails partway, out of quota say, leaves a file or a head nobody reads, and the name's last
 * readable revision stays what open and list return. Why not write the file in place: the adapters have no rename, so
 * an in-place write truncates the only copy first, and a failure after that left the name unreadable (the layout before
 * 2026-12-10, `<key>.dson`, which is still read for a name without heads and removed by its next save).
 * Why defuss-storage's directory adapter on an OPFS folder rather than its OPFS adapter: the OPFS adapter needs a
 * dedicated worker (synchronous access handles), the directory adapter runs on the page's thread, and a patch is a few
 * kilobytes written on a click. Two pages saving one name at the same moment can pick the same head number; the
 * later write wins.
 * VERIFIED: tests/ui/patch-store.test.ts (on defuss-storage's memory adapter, and on its folder adapter on disk, where
 * a save into a folder that refuses new files fails and the name still opens its last revision); e2e/docs.ts saves
 * and opens a patch in the browser's OPFS. */
import type { StorageAdapter } from 'defuss-storage';
import { createDirectoryStorage } from 'defuss-storage/directory';
import { patchName, readPatch, writePatch, type PatchFile } from './format.ts';
import type { PatchDoc } from './model.ts';

export interface SavedPatch {
  name: string;
  saved: Date;
}

export interface PatchStore {
  /** The saved patches, newest first. A name with no readable revision is left out. */
  list(): Promise<SavedPatch[]>;
  /** Saves `doc` under `name`, replacing a patch of that name. A save that fails keeps the name's last revision. */
  save(name: string, doc: PatchDoc): Promise<PatchFile>;
  /** The patch saved under `name`; rejects for one that is not there. */
  open(name: string): Promise<PatchFile>;
  /** Removes the patch saved under `name`; false if there was none. */
  remove(name: string): Promise<boolean>;
}

/** 32-bit FNV-1a of a name's UTF-16 code units, as 8 hex digits. */
function hash(name: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < name.length; i++) h = Math.imul(h ^ name.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, '0');
}

/** The start of every file of a patch name: a readable stem of at most 40 characters and the name's hash. */
export function patchKey(name: string): string {
  const n = patchName(name), stem = n.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'patch';
  return `${stem}-${hash(n)}`;
}

/** The file a patch name was saved in before revisions (still read for a name without heads). */
export const fileName = (name: string): string => `${patchKey(name)}.dson`;

const LEGACY = /^([a-z0-9-]+-[0-9a-f]{8})\.dson$/, PAYLOAD = /^([a-z0-9-]+-[0-9a-f]{8})\.[0-9a-f]{16}\.dson$/, HEAD = /^([a-z0-9-]+-[0-9a-f]{8})\.(\d+)\.head$/;
const encoder = new TextEncoder(), decoder = new TextDecoder();

/** The first 16 hex digits of the SHA-256 of `bytes`. */
async function contentHash(bytes: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource));
  return Array.from(d.subarray(0, 8), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Saved patches in any defuss-storage adapter. */
export function patchStore(storage: StorageAdapter): PatchStore {
  const text = async (file: string): Promise<string> => {
    const f = await storage.open(file, { readOnly: true });
    try { return decoder.decode(await f.readExactly(0, await f.size())); } finally { await f.close(); }
  };
  const write = async (file: string, bytes: Uint8Array) => {
    const f = await storage.open(file, { create: true });
    try {
      await f.truncate(0);
      await f.write(0, bytes);
      await f.flush();
    } finally { await f.close(); }
  };
  /** Every file of every key: its heads by number (newest first) and its other files. */
  const files = async () => {
    const keys = new Map<string, { heads: [number, string][]; others: string[] }>();
    const at = (k: string) => keys.get(k) ?? keys.set(k, { heads: [], others: [] }).get(k)!;
    for (const f of await storage.list()) {
      const h = HEAD.exec(f), o = PAYLOAD.exec(f) ?? LEGACY.exec(f);
      if (h) at(h[1]!).heads.push([Number(h[2]), f]);
      else if (o) at(o[1]!).others.push(f);
    }
    for (const v of keys.values()) v.heads.sort((a, b) => b[0] - a[0]);
    return keys;
  };
  /** The key's newest readable revision: the newest head whose file reads, else the file of the old layout. */
  const newest = async (key: string, heads: readonly [number, string][]): Promise<PatchFile> => {
    for (const [, head] of heads) {
      try {
        const payload = (await text(head)).trim();
        if (PAYLOAD.exec(payload)?.[1] === key) return readPatch(await text(payload));
      } catch { /* a torn head or file: the revision before it */ }
    }
    return readPatch(await text(`${key}.dson`));
  };
  return {
    async list() {
      const found = await Promise.all([...(await files())].map(([key, v]) => newest(key, v.heads).then((p) => ({ name: p.name, saved: p.saved }), () => null)));
      return found.filter((p): p is SavedPatch => p !== null).sort((a, b) => b.saved.getTime() - a.saved.getTime());
    },
    async save(name, doc) {
      const key = patchKey(name), content = writePatch(name, doc), bytes = encoder.encode(content);
      const payload = `${key}.${await contentHash(bytes)}.dson`, old = (await files()).get(key) ?? { heads: [], others: [] };
      let same = false;
      try { same = (await text(payload)) === content; } catch { /* not there yet */ }
      if (!same) await write(payload, bytes);
      const n = (old.heads[0]?.[0] ?? 0) + 1, head = `${key}.${n}.head`;
      await write(head, encoder.encode(payload));
      // committed: the older heads and files are no longer read (a removal that fails leaves one more to skip)
      for (const f of [...old.heads.map(([, f]) => f), ...old.others]) if (f !== payload) await storage.remove(f).catch(() => false);
      return readPatch(content);
    },
    async open(name) {
      const key = patchKey(name);
      return newest(key, (await files()).get(key)?.heads ?? []);
    },
    async remove(name) {
      const v = (await files()).get(patchKey(name));
      if (!v) return false;
      let any = false;
      for (const f of [...v.heads.map(([, f]) => f), ...v.others]) any = (await storage.remove(f)) || any;
      return any;
    },
  };
}

/** Saved patches in the browser's origin private file system, in folder `folder`. Rejects where the browser offers
 * none (some private windows): an app can still export and import files. */
export async function opfsPatches(folder = 'defuss-patches'): Promise<PatchStore> {
  if (!navigator.storage?.getDirectory) throw new Error('this browser keeps no files for pages (no origin private file system)');
  const root = await navigator.storage.getDirectory(), dir = await root.getDirectoryHandle(folder, { create: true });
  return patchStore(await createDirectoryStorage(dir as never, { name: `defuss-patches:${folder}` }));
}
