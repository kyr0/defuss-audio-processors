/** A v1 patch as a rack (plans/01-existing-processors-20261210-bfd26955.md A3: "read v1 with original routing and
 * defaults"): the same modules, settings and cables, rendered by src/rack.ts offline or by liveRack in one node, so a
 * patch made in the editor can be bounced. Pure: the patch's modules (their kinds, as the editor gets them) and the
 * processors' specs come in, a RackDoc goes out.
 * The mapping: a module that makes or changes audio, a modulator or a follower becomes a processor node with the
 * parameters the patch saved, switched off when the patch has it off (rack bypass); a parameter cable becomes a
 * modulation cable per target from the source's first output channel, in the knob's scale (paramRange), as the patch
 * engine moves a knob, a value cable from a value source (VALUE_SOURCES) and an event cable into an event (cableEvent); the mixer, whose slots a patch sets to stereo per cable and which sums them at unity, becomes a
 * gain node of 1 that sums its cables; a meter or an analyzer passes its input on, as in the patch, so it becomes a gain
 * node of 1 (its readings are not audio); a muted output becomes a gain of 0 before the output.
 * What a rack cannot play yet is refused with the reason rather than dropped: a recorder (it plays a store) and every
 * MIDI cable (a rack carries no MIDI). The MIDI input and output nodes make no audio, so without cables they are left
 * out, listed in `omitted`; the loudness match of a module's on/off switch is a comparison aid, so the rack plays the
 * module as it is.
 * VERIFIED: tests/ui/patch-rack.test.ts. */
import type { ParamRange } from '../../modulation.ts';
import type { AudioCable, ModCable, RackDoc, RackNode } from '../../rack.ts';
import type { ProcessorSpec } from '../../spec.ts';
import { paramRange } from '../knob.tsx';
import { cableEvent } from '../config.ts';
import { cableType, INPUT, MIDI_INPUT, MIDI_OUTPUT, MOD, OUTPUT, VALUE_SOURCES, type PatchDoc, type PatchModule } from './model.ts';

export interface PatchRack {
  doc: RackDoc;
  /** Nodes left out because they make no audio: their ids and why. */
  omitted: string[];
}

const RACK_IN = 'input', RACK_OUT = 'output';

/** `doc` as a rack: `modules` by node type (the editor's), `processors` by export path ("effects/reverb"). Throws
 * when a node or a cable has no rack equivalent yet. */
export function patchToRack(doc: PatchDoc, modules: ReadonlyMap<string, PatchModule>, processors: Readonly<Record<string, { readonly spec: ProcessorSpec }>>): PatchRack {
  const nodes: RackNode[] = [], audio: AudioCable[] = [], mod: ModCable[] = [], omitted: string[] = [];
  const ids = new Map<string, string>(); // patch node id to rack node id
  const taken = new Set([RACK_IN, RACK_OUT]);
  const own = (id: string) => {
    let rid = id, k = 1;
    while (taken.has(rid)) rid = `${id}~${k++}`;
    taken.add(rid);
    return rid;
  };
  let tail = RACK_OUT;
  for (const node of doc.nodes) {
    if (node.type === INPUT) ids.set(node.id, RACK_IN);
    else if (node.type === OUTPUT) {
      ids.set(node.id, RACK_OUT);
      if (node.data.muted) nodes.push({ id: (tail = own('muted')), kind: 'gain', gain: 0 });
    } else if (node.type === MIDI_INPUT || node.type === MIDI_OUTPUT) omitted.push(`${node.id}: a MIDI ${node.type === MIDI_INPUT ? 'input' : 'output'} makes no audio`);
    else {
      const m = modules.get(node.type) ?? fail(`node ${node.id}: no module ${node.type}`), rid = own(node.id);
      ids.set(node.id, rid);
      const saved = node.data as { params?: Record<string, number>; power?: boolean };
      if (m.kind === 'mix') {
        // the patch sets a slot with a cable to stereo, and mode auto then sums them at unity; mono mode downmixes
        if ((saved.params?.mode ?? 0) === 1 || saved.power === false) fail(`node ${node.id}: the mixer in mono or switched off has no rack equivalent yet`);
        nodes.push({ id: rid, kind: 'gain', gain: 1 });
      } else if (m.kind === 'meter' || m.kind === 'analyzer') nodes.push({ id: rid, kind: 'gain', gain: 1 });
      else if (m.kind === 'recorder' || m.kind === 'midi-recorder') fail(`node ${node.id}: a recorder plays its store, which a rack has not`);
      else {
        const spec = processors[node.type]?.spec ?? fail(`node ${node.id}: no processor ${node.type}`);
        // as the editor restores a saved node (windows.tsx): a parameter the module no longer has is ignored
        const params = Object.fromEntries(Object.entries(saved.params ?? {}).filter(([name, v]) => spec.params.some((q) => q.name === name) && Number.isFinite(v)));
        nodes.push({ id: rid, kind: 'processor', processor: node.type, params, ...(saved.power === false ? { bypass: true } : {}) });
      }
    }
  }
  if (tail !== RACK_OUT) audio.push({ from: tail, to: RACK_OUT });
  const typeOf = new Map(doc.nodes.map((n) => [n.id, n.type]));
  for (const e of doc.edges) {
    const kind = cableType(doc, e);
    if (kind === 'midi') fail(`cable ${e.id}: a rack carries no MIDI yet`);
    const from = ids.get(e.source.node)!, to = ids.get(e.target.node)!;
    if (kind === 'audio') {
      audio.push({ from, to: to === RACK_OUT ? tail : to, ...(e.target.port === 'key' ? { port: 'key' as const } : {}) });
      continue;
    }
    if (e.source.port !== MOD) fail(`cable ${e.id}: a parameter cable leaves a mod output`);
    const spec = processors[typeOf.get(e.target.node)!]?.spec ?? fail(`cable ${e.id}: ${e.target.node} has no parameters`);
    // a value source's cable sets the parameter, a cable into an event fires it (modulation.ts ModOptions)
    const played = modules.get(typeOf.get(e.target.node)!)?.kind ?? 'effect', value = VALUE_SOURCES.has(typeOf.get(e.source.node)!);
    for (const t of e.data?.targets ?? []) {
      const p = spec.params.find((q) => q.name === t.param) ?? fail(`cable ${e.id}: ${spec.name} has no parameter ${t.param}`);
      const range: ParamRange = paramRange(p), mode = cableEvent(t.param, played) ? 'event' as const : value ? 'value' as const : undefined;
      mod.push({ from, channel: 0, to, param: t.param, amount: t.amount, range, ...(mode ? { mode } : {}) });
    }
  }
  return { doc: { nodes, audio, mod }, omitted };
}

const fail = (why: string): never => {
  throw new Error(`patch to rack: ${why}`);
};
