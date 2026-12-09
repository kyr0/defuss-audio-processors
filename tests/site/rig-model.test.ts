import { describe, expect, test } from 'bun:test';
import { chainDelay, defaultRig, diff, INPUT, mixSlots, modulePorts, OUTPUT, validate, type RigDoc } from '../../site/rig/model.ts';

const clone = (d: RigDoc): RigDoc => structuredClone(d);

// requested 2026-12-08 (plans/2026-12-08_21-49_hero-rig-workflow.md R1 to R4)
describe('rig model', () => {
  test('the default rig: input into reverb and saturator, both into the mixer, the mixer into the output', () => {
    const rig = defaultRig();
    expect(rig.nodes.map((n) => n.type)).toEqual([INPUT, 'effects/reverb', 'effects/adaa_saturate', 'utilities/mixer', OUTPUT]);
    expect(rig.edges.map((e) => `${e.source.node}>${e.target.node}.${e.target.port}`)).toEqual(['input>reverb.in', 'input>saturator.in', 'reverb>mixer.in1', 'saturator>mixer.in2', 'mixer>output.in']);
    expect(validate(rig)).toBeNull();
    // the output sits at the bottom
    expect(Math.max(...rig.nodes.map((n) => n.y))).toBe(rig.nodes.find((n) => n.type === OUTPUT)!.y);
  });

  test('the input and the output are locked, one of each', () => {
    const rig = defaultRig();
    expect(rig.nodes.filter((n) => n.locked).map((n) => n.type)).toEqual([INPUT, OUTPUT]);
    const unlocked = clone(rig);
    delete unlocked.nodes[0]!.locked;
    expect(validate(unlocked)).toContain('must be locked');
    const without = clone(rig);
    without.nodes = without.nodes.filter((n) => n.type !== OUTPUT);
    expect(validate(without)).toContain('exactly one output');
  });

  test('ports: audio in and out, a key for keyed modules, the mixer\'s slots; inputs sum any number of cables', () => {
    expect(modulePorts('effect').map((p) => p.id)).toEqual(['in', 'out']);
    expect(modulePorts('keyed').map((p) => p.id)).toEqual(['in', 'key', 'out']);
    expect(modulePorts('mix').map((p) => p.id)).toEqual(['in1', 'in2', 'in3', 'in4', 'out']);
    expect(modulePorts('effect').filter((p) => p.direction === 'input').every((p) => p.maxConnections === 0)).toBe(true);
  });

  test('diff: a module added and cabled in, then removed with its cables', () => {
    const a = defaultRig(), b = clone(a);
    b.nodes.push({ ...b.nodes[1]!, id: 'chorus', type: 'effects/chorus', title: 'Chorus' });
    b.edges.push({ id: 'e6', source: { node: 'input', port: 'out' }, target: { node: 'chorus', port: 'in' } });
    expect(diff(a, b).map((o) => `${o.op}:${'node' in o ? o.node.id : o.edge.id}`)).toEqual(['add:chorus', 'connect:e6']);
    expect(diff(b, a).map((o) => `${o.op}:${'node' in o ? o.node.id : o.edge.id}`)).toEqual(['disconnect:e6', 'remove:chorus']);
  });

  test('diff: a moved node changes nothing; a cable moved to another port reconnects; settings are data', () => {
    const a = defaultRig(), moved = clone(a);
    moved.nodes[1]!.x += 100;
    expect(diff(a, moved)).toEqual([]);
    const rewired = clone(a);
    rewired.edges[2]!.target.port = 'in3';
    expect(diff(a, rewired).map((o) => o.op)).toEqual(['disconnect', 'connect']);
    const muted = clone(a);
    muted.nodes[4]!.data = { muted: true };
    expect(diff(a, muted)).toEqual([{ op: 'data', node: muted.nodes[4]! }]);
  });

  test('the mixer\'s slots follow its cables', () => {
    const rig = defaultRig();
    expect(mixSlots(rig, 'mixer')).toEqual({ in1: 2, in2: 2, in3: 0, in4: 0, in5: 0, in6: 0, in7: 0, in8: 0 });
    rig.edges = rig.edges.filter((e) => e.target.port !== 'in1');
    expect(mixSlots(rig, 'mixer').in1).toBe(0);
  });

  test('the chain delay is the slowest path from input to output', () => {
    const rig = defaultRig(), ms: Record<string, number | null> = { reverb: 3, saturator: 5, mixer: 2 };
    expect(chainDelay(rig, (id) => ms[id] ?? null)).toBe(7);
    ms.saturator = null;
    expect(chainDelay(rig, (id) => ms[id] ?? null)).toBe(5);
    rig.edges = rig.edges.filter((e) => e.target.node !== 'output');
    expect(chainDelay(rig, (id) => ms[id] ?? null)).toBeNull();
  });
});
