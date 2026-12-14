/** A patch: modules, an input and an output, joined by cables (plans/2026-12-09_02-10_patch-components-param-cables.md,
 * requested 2026-12-08 and 2026-12-09), as a document of defuss-shadcn's workflow editor. Audio cables carry stereo
 * audio from an output to an input, where any number of them sum; parameter cables carry a control signal from a
 * modulator to a module's parameters, each target with its amount. This module is pure: it builds nodes and cables,
 * checks a document, and turns two documents into the operations the audio engine applies (src/ui/patch/engine.ts),
 * so the editor and the engine never compare documents themselves.
 * Why operations rather than rebuilding the graph on every edit: a rebuild restarts every module (a reverb loses its
 * tail, the input restarts) for a change that touched one cable.
 * VERIFIED: tests/ui/patch-model.test.ts. */

/** audio: stereo audio; param: a one-channel control signal; midi: MIDI messages, raw bytes with their times
 * (plans/2026-12-09_17-05_recorders.md). */
export type PortType = 'audio' | 'param' | 'midi';

export interface PatchPort {
  id: string;
  label: string;
  direction: 'input' | 'output';
  type: PortType;
  /** 0: any number of cables, summed. */
  maxConnections?: number;
}

export interface PatchNode {
  id: string;
  type: string;
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
  ports: PatchPort[];
  data: Record<string, unknown>;
  locked?: boolean;
}

/** One parameter a parameter cable moves, by `amount` of its knob's turn (-1 to 1). */
export interface ParamTarget {
  param: string;
  amount: number;
}

export interface PatchEdge {
  id: string;
  source: { node: string; port: string };
  target: { node: string; port: string };
  /** 'param' for a parameter cable (the editor's connection type, drawn dashed). */
  type?: string;
  label?: string;
  /** A parameter cable's targets. */
  data?: { targets?: ParamTarget[] };
}

export interface PatchDoc {
  schemaVersion: 1;
  id: string;
  title: string;
  nodes: PatchNode[];
  edges: PatchEdge[];
  groups: never[];
}

/** A module a patch offers. */
export interface PatchModule {
  /** The export path: "effects/reverb". */
  path: string;
  /** The name in the palette and a new node's title. */
  label: string;
  /** The palette group. */
  group: string;
  /** effect: audio in and out; keyed: and a key input; mix: the mixer's slots; modulator: a control signal out (an
   * LFO); follower: audio in, a control signal out (an envelope follower); meter: an analyzer that runs in the
   * AudioWorklet (its view maps its readings); analyzer: a tool that runs on the main thread (its view's live
   * analysis). Both pass their input on unchanged. recorder: audio in, a store, audio out (the sample recorder);
   * midi-recorder: MIDI in, a store, MIDI out (the MIDI recorder). producer: MIDI in, audio out (an oscillator, noise,
   * the sample source); triggered: MIDI in, a control signal out (the arp, the parameter producer, the trigger random,
   * the envelope); sequencer: a triggered modulator that also sends its steps as MIDI notes (the arp, requested
   * 2026-12-13); midi-transformer: MIDI in, MIDI out (plans/2026-12-09_22-58_midi-producers-transformer.md);
   * midi-effect: audio and MIDI in, audio out (an effect whose own MIDI map, ProcessorSpec.midi, MIDI plays: defuss_reverb). */
  kind: ModuleKind;
  /** The module's picture, as SVG markup. */
  icon: string;
}

export type ModuleKind =
  | 'effect' | 'keyed' | 'mix' | 'modulator' | 'follower' | 'meter' | 'analyzer' | 'recorder' | 'midi-recorder' | 'producer' | 'triggered'
  | 'sequencer' | 'midi-transformer' | 'midi-effect';

export const INPUT = 'patch/input', OUTPUT = 'patch/output';
/** Modules whose control output is a value in the units of the parameter it drives (an arp's notes 48 to 72, a
 * parameter producer's Hz), not a 0 to 1 signal: their cables are value cables (modulation.ts ModOptions), which set
 * the parameter at amount 1 (requested 2026-12-12). */
export const VALUE_SOURCES: ReadonlySet<string> = new Set(['producers/arp', 'producers/parameter_producer', 'modulators/interpolator', 'utilities/portamento_slope']);
/** The MIDI input and output nodes: any number of each, deleted like modules (requested 2026-12-09). */
export const MIDI_INPUT = 'patch/midi-input', MIDI_OUTPUT = 'patch/midi-output';
/** The mixer's slots a patch shows as inputs (of its eight). */
export const MIX_PORTS = 4;
/** The port every module has for parameter cables, the one a modulator sends on, and a producer's MIDI input. */
export const PARAMS = 'params', MOD = 'mod', MIDI = 'midi';
/** A card's width and the room of its header, a port row and its body (world units). */
const WIDTH = 190, HEAD = 44, ROW = 26, BODY = 58;

const port = (id: string, label: string, direction: PatchPort['direction'], type: PortType = 'audio'): PatchPort =>
  direction === 'input' ? { id, label, direction, type, maxConnections: 0 } : { id, label, direction, type };

/** A module node type's ports: its audio ports, the parameter input of every module with knobs, and a modulator's
 * output. */
export function modulePorts(kind: ModuleKind): PatchPort[] {
  const out = port('out', 'out L+R', 'output'), params = port(PARAMS, 'params', 'input', 'param'), mod = port(MOD, 'mod out', 'output', 'param');
  if (kind === 'keyed') return [port('in', 'in L+R', 'input'), port('key', 'key L+R', 'input'), params, out];
  // the mixer's slots are switches, no knob a cable could move
  if (kind === 'mix') return [...Array.from({ length: MIX_PORTS }, (_, k) => port(`in${k + 1}`, `in ${k + 1}`, 'input')), out];
  if (kind === 'modulator') return [params, mod];
  if (kind === 'follower') return [port('in', 'in L+R', 'input'), params, mod];
  // an analyzer measures what it hears and passes it on, like an analyzer insert: a cable moving its settings would
  // measure nothing useful (requested 2026-12-09)
  if (kind === 'meter' || kind === 'analyzer') return [port('in', 'in L+R', 'input'), out];
  // a recorder plays its store out; its parameters (the playback position) take cables
  if (kind === 'midi-recorder' || kind === 'midi-transformer') return [port('in', 'MIDI in', 'input', 'midi'), params, port('out', 'MIDI out', 'output', 'midi')];
  // MIDI plays the producers' notes and starts the triggered modulators (D1, D4)
  if (kind === 'producer') return [port(MIDI, 'MIDI in', 'input', 'midi'), params, out];
  if (kind === 'midi-effect') return [port('in', 'in L+R', 'input'), port(MIDI, 'MIDI in', 'input', 'midi'), params, out];
  if (kind === 'triggered') return [port(MIDI, 'MIDI in', 'input', 'midi'), params, mod];
  if (kind === 'sequencer') return [port(MIDI, 'MIDI in', 'input', 'midi'), params, mod, port('out', 'MIDI out', 'output', 'midi')];
  return [port('in', 'in L+R', 'input'), params, out];
}

export const INPUT_PORTS = [port('out', 'out L+R', 'output')];
export const OUTPUT_PORTS = [port('in', 'in L+R', 'input')];
export const MIDI_INPUT_PORTS = [port('out', 'MIDI out', 'output', 'midi')];
export const MIDI_OUTPUT_PORTS = [port('in', 'MIDI in', 'input', 'midi')];

/** A card's height for its ports. */
export const heightFor = (ports: readonly PatchPort[]) =>
  HEAD + ROW * Math.max(ports.filter((p) => p.direction === 'input').length, ports.filter((p) => p.direction === 'output').length) + BODY;

/** A node at (x, y) with its ports. */
export const patchNode = (id: string, type: string, title: string, x: number, y: number, ports: PatchPort[], data: Record<string, unknown> = {}): PatchNode =>
  ({ id, type, title, x, y, width: WIDTH, height: heightFor(ports), ports, data });

/** An audio cable from `from`'s output to `to`'s input `port`. */
export const audioCable = (id: string, from: string, to: string, port = 'in'): PatchEdge => ({ id, source: { node: from, port: 'out' }, target: { node: to, port } });

/** A parameter cable from modulator `from` to module `to`, moving its `targets`. */
export const paramCable = (id: string, from: string, to: string, targets: ParamTarget[]): PatchEdge =>
  ({ id, source: { node: from, port: MOD }, target: { node: to, port: PARAMS }, type: 'param', label: cableLabel(targets), data: { targets } });

/** A parameter cable's label: its targets and amounts ("cutoff +50%"). */
export const cableLabel = (targets: readonly ParamTarget[]): string =>
  targets.map((t) => `${t.param} ${t.amount >= 0 ? '+' : '-'}${Math.round(Math.abs(t.amount) * 100)}%`).join(', ');

const portOf = (doc: Pick<PatchDoc, 'nodes'>, end: PatchEdge['source']) => doc.nodes.find((n) => n.id === end.node)?.ports.find((p) => p.id === end.port);

/** Whether `edge` carries a control signal (it leaves a parameter output). */
export const isParamCable = (doc: Pick<PatchDoc, 'nodes'>, edge: PatchEdge): boolean => portOf(doc, edge.source)?.type === 'param';

/** What `edge` carries: its source port's type (audio for a cable of a port the document lacks). */
export const cableType = (doc: Pick<PatchDoc, 'nodes'>, edge: PatchEdge): PortType => portOf(doc, edge.source)?.type ?? 'audio';

/** Null when the document is a patch: one input and one output node, cables from an output to an input of the same
 * type, and a parameter cable's amounts in -1 to 1. */
export function validate(doc: Pick<PatchDoc, 'nodes' | 'edges'>): string | null {
  for (const type of [INPUT, OUTPUT]) {
    const found = doc.nodes.filter((n) => n.type === type);
    if (found.length !== 1) return `the patch needs exactly one ${type === INPUT ? 'input' : 'output'} node, it has ${found.length}`;
  }
  for (const e of doc.edges) {
    const from = portOf(doc, e.source), to = portOf(doc, e.target);
    if (from?.direction !== 'output' || to?.direction !== 'input') return `cable ${e.id} does not join an output to an input`;
    if (from.type !== to.type) return `cable ${e.id} joins a ${from.type} port to an input of type ${to.type}`;
    for (const t of e.data?.targets ?? []) if (!(typeof t.param === 'string' && Math.abs(t.amount) <= 1)) return `cable ${e.id} has a target out of range`;
  }
  return null;
}

export type PatchOp =
  | { op: 'disconnect'; edge: PatchEdge }
  | { op: 'remove'; node: PatchNode }
  | { op: 'add'; node: PatchNode }
  | { op: 'connect'; edge: PatchEdge }
  | { op: 'data'; node: PatchNode }
  | { op: 'retarget'; edge: PatchEdge };

const sameEnds = (a: PatchEdge, b: PatchEdge) =>
  a.source.node === b.source.node && a.source.port === b.source.port && a.target.node === b.target.node && a.target.port === b.target.port;
const sameTargets = (a: PatchEdge, b: PatchEdge) => JSON.stringify(a.data?.targets ?? []) === JSON.stringify(b.data?.targets ?? []);

/** What turns `prev` into `next` for the audio: cables off first, then nodes out, nodes in, cables on, the nodes'
 * settings, and the new targets of parameter cables that kept their ends. A node whose type changed is removed and
 * added again; moves, titles and labels change nothing. */
export function diff(prev: Pick<PatchDoc, 'nodes' | 'edges'>, next: Pick<PatchDoc, 'nodes' | 'edges'>): PatchOp[] {
  const before = new Map(prev.nodes.map((n) => [n.id, n])), after = new Map(next.nodes.map((n) => [n.id, n]));
  const kept = (id: string) => before.get(id)?.type === after.get(id)?.type && before.has(id) && after.has(id);
  const edgesBefore = new Map(prev.edges.map((e) => [e.id, e])), edgesAfter = new Map(next.edges.map((e) => [e.id, e]));
  const stays = (e: PatchEdge, other: Map<string, PatchEdge>) => { const o = other.get(e.id); return !!o && sameEnds(o, e) && kept(e.source.node) && kept(e.target.node); };
  const ops: PatchOp[] = [];
  for (const e of prev.edges) if (!stays(e, edgesAfter)) ops.push({ op: 'disconnect', edge: e });
  for (const n of prev.nodes) if (!kept(n.id)) ops.push({ op: 'remove', node: n });
  for (const n of next.nodes) if (!kept(n.id)) ops.push({ op: 'add', node: n });
  for (const e of next.edges) if (!stays(e, edgesBefore)) ops.push({ op: 'connect', edge: e });
  for (const n of next.nodes) if (kept(n.id) && JSON.stringify(before.get(n.id)!.data) !== JSON.stringify(n.data)) ops.push({ op: 'data', node: n });
  for (const e of next.edges) if (stays(e, edgesBefore) && !sameTargets(edgesBefore.get(e.id)!, e)) ops.push({ op: 'retarget', edge: e });
  return ops;
}

/** The mixer's slot parameters for its cables: a slot with a cable is stereo, one without is off. */
export function mixSlots(doc: Pick<PatchDoc, 'edges'>, mixer: string): Record<string, number> {
  const used = new Set(doc.edges.filter((e) => e.target.node === mixer).map((e) => e.target.port));
  return Object.fromEntries(Array.from({ length: 8 }, (_, k) => [`in${k + 1}`, used.has(`in${k + 1}`) ? 2 : 0]));
}

/** The longest delay from the input to the output along audio cables: the sum of the nodes' delays along the slowest
 * path, or null when no path joins them or a node on every path has no reading yet. The document has no cycles (the
 * editor refuses them). */
export function chainDelay(doc: Pick<PatchDoc, 'nodes' | 'edges'>, delayOf: (id: string) => number | null): number | null {
  const input = doc.nodes.find((n) => n.type === INPUT)?.id, output = doc.nodes.find((n) => n.type === OUTPUT)?.id;
  if (!input || !output) return null;
  const audio = doc.edges.filter((e) => cableType(doc, e) === 'audio');
  const memo = new Map<string, number | null>();
  const from = (id: string, seen: Set<string>): number | null => {
    if (memo.has(id)) return memo.get(id)!;
    if (id === output) return 0;
    if (seen.has(id)) return null;
    seen.add(id);
    const own = id === input ? 0 : delayOf(id);
    let best: number | null = null;
    if (own !== null) for (const e of audio) if (e.source.node === id) {
      const rest = from(e.target.node, seen);
      if (rest !== null) best = Math.max(best ?? -Infinity, own + rest);
    }
    seen.delete(id);
    memo.set(id, best);
    return best;
  };
  return from(input, new Set());
}
