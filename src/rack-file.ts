/** Rack files (plans/01-existing-processors-20261210-bfd26955.md A3, "store ... per-id bypass" and assets; human
 * decisions 2026-12-10: racks get their own extension, .drack, and a rack file hosts the module presets its nodes
 * refer to, so a rack with custom settings per module is one file without references to others):
 *
 *     { format: 'defuss-rack', version: 1, name: string, saved: Date, presets: { [id]: RackPreset }, rack: RackDoc }
 *
 * as DSON text (defuss-dson, as the patch editor's .dpatch files): DSON keeps the save date as a Date, and later
 * versions can hold values JSON loses (a baked curve's Float32Array) without a format of their own. A processor node
 * with `preset: id` takes that preset's parameters, under any it sets itself; `rackOf` resolves them into the RackDoc
 * that compileRack and renderRack take. Why presets inside the file rather than references to preset files: a rack is
 * shared as one file, and a reference to a file that did not travel with it would play a different sound. Why a kind of
 * its own rather than version 2 of .dpatch: a .dpatch holds the patch editor's graph, with its layout and its view
 * settings; a version number tracks how one kind of file changes, not which kind it is.
 * Reading validates the file's shape and the presets its nodes name, since a file comes from anywhere; given the
 * processors, it also compiles the resolved rack, so every refusal compileRack makes (an unknown processor or
 * parameter, a cable to nowhere, a cycle without delay) comes with the reason before anything plays. defuss-dson is an
 * optional peer of this package, loaded when a rack file is read or written, so the package root stays importable
 * without it.
 * VERIFIED: tests/rack-file.test.ts; make e2e writes, reads and renders a rack file from the packed package. */
import { compileRack, type RackDoc, type RackNode, type RackOptions } from './rack.ts';

export const RACK_FORMAT = 'defuss-rack';
export const RACK_VERSION = 1;
/** The file extension of rack files. */
export const RACK_EXTENSION = '.drack';

/** A module preset a rack file hosts: a processor's parameters under a name. */
export interface RackPreset {
  name: string;
  /** The processor's export path ("effects/reverb"); a node that names the preset runs the same processor. */
  processor: string;
  params: Readonly<Record<string, number>>;
}

export interface RackFile {
  format: typeof RACK_FORMAT;
  version: typeof RACK_VERSION;
  name: string;
  saved: Date;
  presets: Readonly<Record<string, RackPreset>>;
  rack: RackDoc;
}

async function dson(): Promise<{ stringify(v: unknown): string; parse(t: string): unknown }> {
  try {
    return (await import('defuss-dson')).DSON;
  } catch {
    throw new Error('rack files need the package defuss-dson (an optional peer): bun add defuss-dson');
  }
}

const obj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const fail = (why: string): never => { throw new Error(`rack file: ${why}`); };

/** A rack's or a preset's name: trimmed, 1 to 80 characters. */
function name(n: unknown, what: string): string {
  const t = typeof n === 'string' ? n.trim() : '';
  return t && t.length <= 80 ? t : fail(`${what} needs a name of 1 to 80 characters`);
}

function checkPresets(presets: unknown): Record<string, RackPreset> {
  if (!obj(presets)) fail('presets is not an object of presets by id');
  const out: Record<string, RackPreset> = {};
  for (const [id, p] of Object.entries(presets as Record<string, unknown>)) {
    if (!id || !obj(p) || typeof p.processor !== 'string' || !p.processor || !obj(p.params)) fail(`preset ${id} needs a processor and params`);
    const q = p as Record<string, unknown>, params = q.params as Record<string, unknown>;
    for (const [k, v] of Object.entries(params)) if (typeof v !== 'number' || !Number.isFinite(v)) fail(`preset ${id}: ${k} is not a finite number`);
    out[id] = { name: name(q.name, `preset ${id}`), processor: q.processor as string, params: params as Record<string, number> };
  }
  return out;
}

/** The shape of a rack document, and the presets its nodes name; compileRack checks the rest. */
function checkRack(rack: unknown, presets: Readonly<Record<string, RackPreset>>): RackDoc {
  if (!obj(rack) || !Array.isArray(rack.nodes) || !Array.isArray(rack.audio)) fail('rack needs nodes and audio cables');
  const r = rack as Record<string, unknown>;
  if (r.mod !== undefined && !Array.isArray(r.mod)) fail('rack: mod is not a list of cables');
  if (r.tempo !== undefined && !Array.isArray(r.tempo)) fail('rack: tempo is not a list of segments');
  for (const n of r.nodes as unknown[]) {
    if (!obj(n) || typeof n.id !== 'string' || typeof n.kind !== 'string') fail('a node needs an id and a kind');
    const node = n as Record<string, unknown>;
    if (node.preset === undefined) continue;
    const p = presets[node.preset as string] ?? fail(`node ${node.id}: no preset ${String(node.preset)} in the file`);
    if (node.kind !== 'processor' || node.processor !== p.processor) fail(`node ${node.id}: preset ${String(node.preset)} is for ${p.processor}`);
  }
  return rack as unknown as RackDoc;
}

/** `rack` with every node's preset resolved: the preset's parameters, then the node's own over them. */
export function rackOf(file: Pick<RackFile, 'presets' | 'rack'>): RackDoc {
  const nodes = file.rack.nodes.map((n): RackNode => {
    if (n.kind !== 'processor' || n.preset === undefined) return n;
    const { preset, ...rest } = n, p = file.presets[preset] ?? fail(`node ${n.id}: no preset ${preset} in the file`);
    return { ...rest, params: { ...p.params, ...n.params } };
  });
  return { ...file.rack, nodes };
}

/** The DSON text of `rack` saved as `name`, with the presets its nodes name. Refuses a rack whose nodes name a preset
 * it lacks, so a written file always reads. */
export async function writeRackFile(rackName: string, rack: RackDoc, options: { presets?: Readonly<Record<string, RackPreset>>; saved?: Date } = {}): Promise<string> {
  const presets = checkPresets(options.presets ?? {});
  const file: RackFile = { format: RACK_FORMAT, version: RACK_VERSION, name: name(rackName, 'a rack'), saved: options.saved ?? new Date(), presets, rack: checkRack(rack, presets) };
  return (await dson()).stringify(file);
}

/** The rack file in `text`; throws with the reason for text that is not one: not DSON, another format (a .dpatch is
 * the patch editor's graph), a newer version, a malformed rack or preset, a node naming a preset the file lacks, and,
 * given `processors`, anything compileRack refuses in the resolved rack. */
export async function readRackFile(text: string, processors?: RackOptions['processors']): Promise<RackFile> {
  const DSON = await dson();
  let file: unknown;
  try { file = DSON.parse(text); } catch { fail('the text is not DSON'); }
  if (!obj(file)) fail('not a rack file');
  const f = file as Record<string, unknown>;
  if (f.format === 'defuss-patch') fail('this is a patch editor file (.dpatch): open it in the patch editor');
  if (f.format !== RACK_FORMAT) fail('not a rack file');
  if (!Number.isInteger(f.version) || (f.version as number) < 1) fail('no valid version');
  if ((f.version as number) > RACK_VERSION) fail(`version ${f.version} is newer than this version reads (${RACK_VERSION})`);
  const saved = f.saved instanceof Date && !Number.isNaN(f.saved.getTime()) ? f.saved : fail('no save date');
  const presets = checkPresets(f.presets ?? {});
  const out: RackFile = { format: RACK_FORMAT, version: RACK_VERSION, name: name(f.name, 'a rack'), saved, presets, rack: checkRack(f.rack, presets) };
  if (processors) await compileRack(rackOf(out), { sampleRate: 48000, processors });
  return out;
}
