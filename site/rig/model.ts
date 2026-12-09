/** The hero rig's document (plans/2026-12-08_21-49_hero-rig-workflow.md, requested 2026-12-08): a workflow of audio
 * nodes for defuss-shadcn's workflow editor. One input node (the microphone or a recording, out as L+R) and one output
 * node (the speakers), both locked, and modules between them, wired by stereo cables. This module is pure: it builds
 * the default rig, checks a document, and turns two documents into the operations the audio engine applies, so the
 * editor and the engine never compare documents themselves.
 * Why operations rather than rebuilding the graph on every edit: a rebuild restarts every module (a reverb loses its
 * tail, the input restarts) for a change that touched one cable.
 * VERIFIED: tests/site/rig-model.test.ts. */

export interface RigPort {
  id: string;
  label: string;
  direction: 'input' | 'output';
  type: 'audio';
  /** 0: any number of cables, summed. */
  maxConnections?: number;
}

export interface RigNode {
  id: string;
  type: string;
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
  ports: RigPort[];
  data: Record<string, unknown>;
  locked?: boolean;
}

export interface RigEdge {
  id: string;
  source: { node: string; port: string };
  target: { node: string; port: string };
}

export interface RigDoc {
  schemaVersion: 1;
  id: string;
  title: string;
  nodes: RigNode[];
  edges: RigEdge[];
  groups: never[];
}

/** A module the rig offers (written into the page by scripts/build-docs.ts from the catalog). */
export interface RigModule {
  /** The export path: "effects/reverb". */
  path: string;
  /** The name in the palette and a new node's title. */
  label: string;
  /** The palette group. */
  group: string;
  /** effect: audio in and out; keyed: and a key input; mix: the mixer's slots. */
  kind: 'effect' | 'keyed' | 'mix';
  /** The module's picture (site/icons.ts), as SVG markup. */
  icon: string;
}

export const INPUT = 'rig/input', OUTPUT = 'rig/output';
/** The mixer's slots the rig shows as inputs (of its eight). */
export const MIX_PORTS = 4;
/** A card's width and the room of its header, a port row and its body (world units). */
const WIDTH = 190, HEAD = 44, ROW = 26, BODY = 58;

const port = (id: string, label: string, direction: RigPort['direction']): RigPort =>
  direction === 'input' ? { id, label, direction, type: 'audio', maxConnections: 0 } : { id, label, direction, type: 'audio' };

/** A module node type's ports. */
export function modulePorts(kind: RigModule['kind']): RigPort[] {
  const out = port('out', 'out L+R', 'output');
  if (kind === 'keyed') return [port('in', 'in L+R', 'input'), port('key', 'key L+R', 'input'), out];
  if (kind === 'mix') return [...Array.from({ length: MIX_PORTS }, (_, k) => port(`in${k + 1}`, `in ${k + 1}`, 'input')), out];
  return [port('in', 'in L+R', 'input'), out];
}

export const INPUT_PORTS = [port('out', 'out L+R', 'output')];
export const OUTPUT_PORTS = [port('in', 'in L+R', 'input')];

/** A card's height for its ports. */
export const heightFor = (ports: readonly RigPort[]) =>
  HEAD + ROW * Math.max(ports.filter((p) => p.direction === 'input').length, ports.filter((p) => p.direction === 'output').length) + BODY;

const node = (id: string, type: string, title: string, x: number, y: number, ports: RigPort[], data: Record<string, unknown> = {}, locked = false): RigNode =>
  ({ id, type, title, x, y, width: WIDTH, height: heightFor(ports), ports, data, ...(locked ? { locked } : {}) });

const edge = (id: string, from: string, to: string, port = 'in'): RigEdge => ({ id, source: { node: from, port: 'out' }, target: { node: to, port } });

/** The rig of the request (R4): the input into a reverb and a saturator side by side, both into a mixer, the mixer
 * into the output at the bottom. */
export function defaultRig(): RigDoc {
  return {
    schemaVersion: 1, id: 'rig', title: 'Guitar rig', groups: [],
    nodes: [
      node('input', INPUT, 'Input', 0, 70, INPUT_PORTS, { source: 'default' }, true),
      node('reverb', 'effects/reverb', 'Reverb', 230, 0, modulePorts('effect')),
      node('saturator', 'effects/adaa_saturate', 'Saturator', 230, 160, modulePorts('effect')),
      node('mixer', 'utilities/mixer', 'Mixer', 460, 40, modulePorts('mix')),
      node('output', OUTPUT, 'Output', 500, 262, OUTPUT_PORTS, { muted: false }, true),
    ],
    edges: [edge('e1', 'input', 'reverb'), edge('e2', 'input', 'saturator'), edge('e3', 'reverb', 'mixer', 'in1'), edge('e4', 'saturator', 'mixer', 'in2'), edge('e5', 'mixer', 'output')],
  };
}

/** Null when the document is a rig: one input and one output node, both locked, and cables between known ports. */
export function validate(doc: Pick<RigDoc, 'nodes' | 'edges'>): string | null {
  for (const type of [INPUT, OUTPUT]) {
    const found = doc.nodes.filter((n) => n.type === type);
    if (found.length !== 1) return `the rig needs exactly one ${type === INPUT ? 'input' : 'output'} node, it has ${found.length}`;
    if (!found[0]!.locked) return `the ${type === INPUT ? 'input' : 'output'} node must be locked`;
  }
  const ports = new Map(doc.nodes.map((n) => [n.id, n.ports]));
  for (const e of doc.edges) {
    const from = ports.get(e.source.node)?.find((p) => p.id === e.source.port), to = ports.get(e.target.node)?.find((p) => p.id === e.target.port);
    if (from?.direction !== 'output' || to?.direction !== 'input') return `cable ${e.id} does not join an output to an input`;
  }
  return null;
}

export type RigOp =
  | { op: 'disconnect'; edge: RigEdge }
  | { op: 'remove'; node: RigNode }
  | { op: 'add'; node: RigNode }
  | { op: 'connect'; edge: RigEdge }
  | { op: 'data'; node: RigNode };

const sameEnds = (a: RigEdge, b: RigEdge) =>
  a.source.node === b.source.node && a.source.port === b.source.port && a.target.node === b.target.node && a.target.port === b.target.port;

/** What turns `prev` into `next` for the audio: cables off first, then nodes out, nodes in, cables on, and the input's
 * and output's settings. A node whose type changed is removed and added again; moves and titles change nothing. */
export function diff(prev: Pick<RigDoc, 'nodes' | 'edges'>, next: Pick<RigDoc, 'nodes' | 'edges'>): RigOp[] {
  const before = new Map(prev.nodes.map((n) => [n.id, n])), after = new Map(next.nodes.map((n) => [n.id, n]));
  const kept = (id: string) => before.get(id)?.type === after.get(id)?.type && before.has(id) && after.has(id);
  const edgesBefore = new Map(prev.edges.map((e) => [e.id, e])), edgesAfter = new Map(next.edges.map((e) => [e.id, e]));
  const stays = (e: RigEdge, other: Map<string, RigEdge>) => { const o = other.get(e.id); return !!o && sameEnds(o, e) && kept(e.source.node) && kept(e.target.node); };
  const ops: RigOp[] = [];
  for (const e of prev.edges) if (!stays(e, edgesAfter)) ops.push({ op: 'disconnect', edge: e });
  for (const n of prev.nodes) if (!kept(n.id)) ops.push({ op: 'remove', node: n });
  for (const n of next.nodes) if (!kept(n.id)) ops.push({ op: 'add', node: n });
  for (const e of next.edges) if (!stays(e, edgesBefore)) ops.push({ op: 'connect', edge: e });
  for (const n of next.nodes) if (kept(n.id) && JSON.stringify(before.get(n.id)!.data) !== JSON.stringify(n.data)) ops.push({ op: 'data', node: n });
  return ops;
}

/** The mixer's slot parameters for its cables: a slot with a cable is stereo, one without is off. */
export function mixSlots(doc: Pick<RigDoc, 'edges'>, mixer: string): Record<string, number> {
  const used = new Set(doc.edges.filter((e) => e.target.node === mixer).map((e) => e.target.port));
  return Object.fromEntries(Array.from({ length: 8 }, (_, k) => [`in${k + 1}`, used.has(`in${k + 1}`) ? 2 : 0]));
}

/** The longest delay from the input to the output: the sum of the nodes' delays along the slowest path, or null when
 * no path joins them or a node on every path has no reading yet. The document has no cycles (the editor refuses them). */
export function chainDelay(doc: Pick<RigDoc, 'nodes' | 'edges'>, delayOf: (id: string) => number | null): number | null {
  const input = doc.nodes.find((n) => n.type === INPUT)?.id, output = doc.nodes.find((n) => n.type === OUTPUT)?.id;
  if (!input || !output) return null;
  const memo = new Map<string, number | null>();
  const from = (id: string, seen: Set<string>): number | null => {
    if (memo.has(id)) return memo.get(id)!;
    if (id === output) return 0;
    if (seen.has(id)) return null;
    seen.add(id);
    const own = id === input ? 0 : delayOf(id);
    let best: number | null = null;
    if (own !== null) for (const e of doc.edges) if (e.source.node === id) {
      const rest = from(e.target.node, seen);
      if (rest !== null) best = Math.max(best ?? -Infinity, own + rest);
    }
    seen.delete(id);
    memo.set(id, best);
    return best;
  };
  return from(input, new Set());
}
