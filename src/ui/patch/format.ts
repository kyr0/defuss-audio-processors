/** The patch file (plans/2026-12-09_02-10_patch-components-param-cables.md R5, requested 2026-12-09): a named patch
 * document as DSON text (defuss-dson), the form a patch is saved in (store.ts), exported as a download and imported
 * from a file. The file carries its own format tag and version, so an import can refuse what is not a patch, and a
 * later version of this package can read older files.
 *
 *     { format: 'defuss-patch', version: 1, name: string, saved: Date, doc: PatchDoc }
 *
 * Why DSON rather than JSON: the file keeps the date it was saved as a Date, and later versions can store values JSON
 * loses (typed arrays of a drawn curve, Maps) without a format of their own; DSON text is still JSON.
 * Reading validates the whole document (its nodes, ports, cables and the patch rules of model.validate), since an
 * imported file comes from anywhere: a malformed one is refused with the reason, never half loaded.
 * VERIFIED: tests/ui/patch-format.test.ts. */
import { DSON } from 'defuss-dson';
import { validate, type PatchDoc, type PatchEdge, type PatchNode, type PatchPort } from './model.ts';

export const PATCH_FORMAT = 'defuss-patch';
export const PATCH_VERSION = 1;
/** The file extension of exported patches. */
export const PATCH_EXTENSION = '.dpatch';

export interface PatchFile {
  format: typeof PATCH_FORMAT;
  version: typeof PATCH_VERSION;
  name: string;
  saved: Date;
  doc: PatchDoc;
}

/** The DSON text of `doc` saved as `name`. */
export function writePatch(name: string, doc: PatchDoc, saved = new Date()): string {
  const file: PatchFile = { format: PATCH_FORMAT, version: PATCH_VERSION, name: patchName(name), saved, doc };
  return DSON.stringify(file);
}

/** A patch's name: trimmed, 1 to 80 characters. */
export function patchName(name: string): string {
  const n = name.trim();
  if (!n || n.length > 80) throw new Error('a patch name has 1 to 80 characters');
  return n;
}

const obj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const str = (x: unknown): x is string => typeof x === 'string' && x.length > 0;
const num = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

function checkPort(p: unknown): p is PatchPort {
  return obj(p) && str(p.id) && typeof p.label === 'string' && (p.direction === 'input' || p.direction === 'output') && (p.type === 'audio' || p.type === 'param' || p.type === 'midi')
    && (p.maxConnections === undefined || (Number.isInteger(p.maxConnections) && (p.maxConnections as number) >= 0));
}

function checkNode(n: unknown): n is PatchNode {
  return obj(n) && str(n.id) && str(n.type) && typeof n.title === 'string' && num(n.x) && num(n.y) && num(n.width) && num(n.height)
    && Array.isArray(n.ports) && n.ports.every(checkPort) && obj(n.data) && (n.locked === undefined || typeof n.locked === 'boolean');
}

const end = (e: unknown) => obj(e) && str(e.node) && str(e.port);

function checkEdge(e: unknown): e is PatchEdge {
  if (!(obj(e) && str(e.id) && end(e.source) && end(e.target))) return false;
  if (e.type !== undefined && typeof e.type !== 'string') return false;
  if (e.label !== undefined && typeof e.label !== 'string') return false;
  if (e.data === undefined) return true;
  if (!obj(e.data)) return false;
  const t = e.data.targets;
  return t === undefined || (Array.isArray(t) && t.every((x) => obj(x) && str(x.param) && num(x.amount)));
}

/** The patch document in `doc`, or the reason it is not one. */
export function checkDoc(doc: unknown): PatchDoc {
  if (!obj(doc) || doc.schemaVersion !== 1 || typeof doc.id !== 'string' || typeof doc.title !== 'string') throw new Error('not a patch document');
  if (!Array.isArray(doc.nodes) || !doc.nodes.every(checkNode)) throw new Error('a node of the patch is malformed');
  if (!Array.isArray(doc.edges) || !doc.edges.every(checkEdge)) throw new Error('a cable of the patch is malformed');
  if (!Array.isArray(doc.groups) || doc.groups.length) throw new Error('a patch has no groups');
  const ids = new Set(doc.nodes.map((n) => (n as PatchNode).id));
  if (ids.size !== doc.nodes.length) throw new Error('two nodes of the patch share an id');
  const problem = validate(doc as unknown as PatchDoc);
  if (problem) throw new Error(problem);
  return doc as unknown as PatchDoc;
}

/** The patch file in `text`; throws with the reason for text that is not one: not DSON, another format, a newer
 * version, or a malformed document. */
export function readPatch(text: string): PatchFile {
  let file: unknown;
  try { file = DSON.parse(text); } catch { throw new Error('not a patch file: the text is not DSON'); }
  if (!obj(file) || file.format !== PATCH_FORMAT) throw new Error('not a patch file');
  if (!Number.isInteger(file.version) || (file.version as number) < 1) throw new Error('the patch file has no valid version');
  if ((file.version as number) > PATCH_VERSION) throw new Error(`the patch file is version ${file.version}, newer than this version reads (${PATCH_VERSION})`);
  if (typeof file.name !== 'string' || !(file.saved instanceof Date) || Number.isNaN(file.saved.getTime())) throw new Error('the patch file has no name or date');
  return { format: PATCH_FORMAT, version: PATCH_VERSION, name: patchName(file.name), saved: file.saved, doc: checkDoc(file.doc) };
}
