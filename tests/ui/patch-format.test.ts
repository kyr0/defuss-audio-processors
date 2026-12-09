/** The patch file (src/ui/patch/format.ts, requested 2026-12-09: a defined, serializable format in defuss-dson). */
import { describe, expect, test } from 'bun:test';
import { DSON } from 'defuss-dson';
import { readPatch, writePatch } from '../../src/ui/patch/format.ts';
import { audioCable, INPUT, INPUT_PORTS, modulePorts, OUTPUT, OUTPUT_PORTS, paramCable, patchNode, type PatchDoc } from '../../src/ui/patch/model.ts';

const doc = (): PatchDoc => ({
  schemaVersion: 1, id: 'p', title: 'Patch', groups: [],
  nodes: [
    patchNode('input', INPUT, 'Input', 0, 0, INPUT_PORTS, { source: 'rec:keys' }, true),
    patchNode('fx', 'effects/chorus', 'Chorus', 200, 0, modulePorts('effect')),
    patchNode('lfo', 'modulators/synth_lfo', 'LFO', 0, 200, modulePorts('modulator')),
    patchNode('output', OUTPUT, 'Output', 400, 0, OUTPUT_PORTS, { muted: false }, true),
  ],
  edges: [audioCable('a', 'input', 'fx'), audioCable('b', 'fx', 'output'), paramCable('c', 'lfo', 'fx', [{ param: 'mix', amount: -0.5 }])],
});

describe('patch file', () => {
  test('a round trip keeps the name, the date and the document', () => {
    const saved = new Date('2026-12-09T10:00:00.000Z');
    const back = readPatch(writePatch('  My rig  ', doc(), saved));
    expect(back.name).toBe('My rig');
    expect(back.saved).toEqual(saved);
    expect(back.doc).toEqual(doc());
  });

  test('other text is refused with its reason', () => {
    expect(() => readPatch('{oops')).toThrow('not DSON');
    expect(() => readPatch(DSON.stringify({ format: 'other', version: 1 }))).toThrow('not a patch file');
    expect(() => readPatch(DSON.stringify({ format: 'defuss-patch', version: 2, name: 'x', saved: new Date(), doc: doc() }))).toThrow('newer');
    expect(() => readPatch(DSON.stringify({ format: 'defuss-patch', version: 1, name: 'x', saved: '2026', doc: doc() }))).toThrow('no name or date');
  });

  test('a malformed or broken document is refused, never half loaded', () => {
    const file = (d: unknown) => DSON.stringify({ format: 'defuss-patch', version: 1, name: 'x', saved: new Date(), doc: d });
    const noOutput = doc();
    noOutput.nodes = noOutput.nodes.filter((n) => n.type !== OUTPUT);
    noOutput.edges = noOutput.edges.filter((e) => e.target.node !== 'output');
    expect(() => readPatch(file(noOutput))).toThrow('exactly one output');
    const badPort = doc() as unknown as { nodes: { ports: { type: string }[] }[] };
    badPort.nodes[1]!.ports[0]!.type = 'midi';
    expect(() => readPatch(file(badPort))).toThrow('node of the patch is malformed');
    const badCable = doc() as unknown as { edges: { data: unknown }[] };
    badCable.edges[2]!.data = { targets: [{ param: 'mix', amount: 'loud' }] };
    expect(() => readPatch(file(badCable))).toThrow('cable of the patch is malformed');
    const twice = doc();
    twice.nodes.push({ ...twice.nodes[1]! });
    expect(() => readPatch(file(twice))).toThrow('share an id');
  });

  test('a name has 1 to 80 characters', () => {
    expect(() => writePatch('   ', doc())).toThrow('1 to 80');
    expect(() => writePatch('x'.repeat(81), doc())).toThrow('1 to 80');
  });
});
