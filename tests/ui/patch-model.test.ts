import { describe, expect, test } from 'bun:test';
import { audioCable, cableType, chainDelay, diff, INPUT, INPUT_PORTS, isParamCable, MIDI_INPUT, MIDI_INPUT_PORTS, MIDI_OUTPUT, MIDI_OUTPUT_PORTS, mixSlots, modulePorts, OUTPUT, OUTPUT_PORTS, paramCable, patchNode, validate, type PatchDoc } from '../../src/ui/patch/model.ts';

/** A rig like the site's: the input into two effects side by side, both into a mixer, the mixer into the output. */
const defaultRig = (): PatchDoc => ({
  schemaVersion: 1, id: 'rig', title: 'Rig', groups: [],
  nodes: [
    patchNode('input', INPUT, 'Input', 0, 70, INPUT_PORTS, { source: 'default' }),
    patchNode('reverb', 'effects/reverb', 'Reverb', 230, 0, modulePorts('effect')),
    patchNode('saturator', 'effects/adaa_saturate', 'Saturator', 230, 160, modulePorts('effect')),
    patchNode('mixer', 'utilities/mixer', 'Mixer', 460, 40, modulePorts('mix')),
    patchNode('output', OUTPUT, 'Output', 500, 262, OUTPUT_PORTS, { muted: false }),
  ],
  edges: [audioCable('e1', 'input', 'reverb'), audioCable('e2', 'input', 'saturator'), audioCable('e3', 'reverb', 'mixer', 'in1'), audioCable('e4', 'saturator', 'mixer', 'in2'), audioCable('e5', 'mixer', 'output')],
});

const clone = (d: PatchDoc): PatchDoc => structuredClone(d);

// requested 2026-12-08 (plans/2026-12-08_21-49_hero-rig-workflow.md R1 to R4)
describe('patch model', () => {
  // the input and the output move like the modules (requested 2026-12-09): a patch needs one of each, not a lock
  test('one input and one output, neither locked', () => {
    const rig = defaultRig();
    expect(rig.nodes.some((n) => n.locked)).toBe(false);
    expect(validate(rig)).toBeNull();
    const twice = clone(rig);
    twice.nodes.push({ ...twice.nodes[0]!, id: 'input2' });
    expect(validate(twice)).toContain('exactly one input');
    const without = clone(rig);
    without.nodes = without.nodes.filter((n) => n.type !== OUTPUT);
    expect(validate(without)).toContain('exactly one output');
  });

  test('ports: audio in and out, a key for keyed modules, the mixer\'s slots, parameters on every module, a modulator\'s control out; inputs sum any number of cables', () => {
    expect(modulePorts('effect').map((p) => p.id)).toEqual(['in', 'params', 'out']);
    expect(modulePorts('keyed').map((p) => p.id)).toEqual(['in', 'key', 'params', 'out']);
    expect(modulePorts('mix').map((p) => p.id)).toEqual(['in1', 'in2', 'in3', 'in4', 'out']);
    expect(modulePorts('modulator').map((p) => `${p.id}:${p.type}`)).toEqual(['params:param', 'mod:param']);
    expect(modulePorts('follower').map((p) => `${p.id}:${p.type}`)).toEqual(['in:audio', 'params:param', 'mod:param']);
    expect(modulePorts('effect').filter((p) => p.direction === 'input').every((p) => p.maxConnections === 0)).toBe(true);
  });

  // requested 2026-12-09: an analyzer hears its input and passes it on, with no parameters for a cable
  test('an analyzer, a meter or a tool, has an audio input and passes it on', () => {
    for (const kind of ['meter', 'analyzer'] as const) expect(modulePorts(kind).map((p) => `${p.id}:${p.type}:${p.direction}`)).toEqual(['in:audio:input', 'out:audio:output']);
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

  // requested 2026-12-09 (plans/2026-12-09_02-10_patch-components-param-cables.md R2)
  test('parameter cables: a modulator to a module\'s parameters, checked by type and amount', () => {
    const rig = defaultRig();
    rig.nodes.push(patchNode('lfo', 'modulators/synth_lfo', 'LFO', 0, 250, modulePorts('modulator')));
    rig.edges.push(paramCable('p1', 'lfo', 'saturator', [{ param: 'drive', amount: 0.5 }]));
    expect(validate(rig)).toBeNull();
    expect(rig.edges.at(-1)!.label).toBe('drive +50%');
    expect(isParamCable(rig, rig.edges.at(-1)!)).toBe(true);
    expect(isParamCable(rig, rig.edges[0]!)).toBe(false);
    const wrong = clone(rig);
    wrong.edges.push({ id: 'x', source: { node: 'lfo', port: 'mod' }, target: { node: 'reverb', port: 'in' } });
    expect(validate(wrong)).toContain('joins a param port to an input of type audio');
    const loud = clone(rig);
    loud.edges.at(-1)!.data!.targets![0]!.amount = 2;
    expect(validate(loud)).toContain('out of range');
  });

  test('diff: a parameter cable\'s new targets retarget it; new ends reconnect it', () => {
    const a = defaultRig();
    a.nodes.push(patchNode('lfo', 'modulators/synth_lfo', 'LFO', 0, 250, modulePorts('modulator')));
    a.edges.push(paramCable('p1', 'lfo', 'saturator', [{ param: 'drive', amount: 0.5 }]));
    const b = clone(a);
    b.edges[5] = paramCable('p1', 'lfo', 'saturator', [{ param: 'drive', amount: -0.25 }, { param: 'mix', amount: 0.1 }]);
    expect(diff(a, b)).toEqual([{ op: 'retarget', edge: b.edges[5]! }]);
    const c = clone(a);
    c.edges[5]!.target.node = 'reverb';
    expect(diff(a, c).map((o) => o.op)).toEqual(['disconnect', 'connect']);
  });

  test('the chain delay follows audio cables only', () => {
    const rig = defaultRig(), ms: Record<string, number | null> = { reverb: 3, saturator: 5, mixer: 2, lfo: 100 };
    rig.nodes.push(patchNode('lfo', 'modulators/synth_lfo', 'LFO', 0, 250, modulePorts('modulator')));
    rig.edges.push(paramCable('p1', 'lfo', 'reverb', [{ param: 'wet', amount: 0.5 }]));
    expect(chainDelay(rig, (id) => ms[id] ?? null)).toBe(7);
  });

  // requested 2026-12-09 (plans/2026-12-09_17-05_recorders.md R5, R11): MIDI ports, any number of MIDI nodes, and
  // recorders whose position takes parameter cables
  test('MIDI: the recorders\' ports, MIDI cables checked by type, any number of MIDI nodes, the chain delay on audio only', () => {
    expect(modulePorts('recorder').map((p) => `${p.id}:${p.type}:${p.direction}`)).toEqual(['in:audio:input', 'params:param:input', 'out:audio:output']);
    expect(modulePorts('midi-recorder').map((p) => `${p.id}:${p.type}:${p.direction}`)).toEqual(['in:midi:input', 'params:param:input', 'out:midi:output']);
    const rig = defaultRig(), ms: Record<string, number | null> = { reverb: 3, saturator: 5, mixer: 2, rec: 100 };
    rig.nodes.push(patchNode('mi', MIDI_INPUT, 'MIDI input', 0, 300, MIDI_INPUT_PORTS), patchNode('mi2', MIDI_INPUT, 'MIDI input', 0, 400, MIDI_INPUT_PORTS),
      patchNode('rec', 'recorders/midi_recorder', 'MIDI recorder', 230, 300, modulePorts('midi-recorder')), patchNode('mo', MIDI_OUTPUT, 'MIDI output', 460, 300, MIDI_OUTPUT_PORTS));
    rig.edges.push(audioCable('m1', 'mi', 'rec'), audioCable('m2', 'rec', 'mo'), audioCable('m3', 'mi2', 'mo'));
    expect(validate(rig)).toBeNull();
    expect(cableType(rig, rig.edges.find((e) => e.id === 'm1')!)).toBe('midi');
    expect(chainDelay(rig, (id) => ms[id] ?? null)).toBe(7);
    const crossed = clone(rig);
    crossed.edges.push(audioCable('x', 'mi', 'reverb'));
    expect(validate(crossed)).toContain('joins a midi port to an input of type audio');
  });

  // requested 2026-12-09 (plans/2026-12-09_22-58_midi-producers-transformer.md R1, R2, D4)
  test('MIDI: producers and triggered modulators take MIDI and parameters; the transformer passes MIDI on', () => {
    const ports = (kind: Parameters<typeof modulePorts>[0]) => modulePorts(kind).map((p) => `${p.id}:${p.type}:${p.direction}`).join(' ');
    expect(ports('producer')).toBe('midi:midi:input params:param:input out:audio:output');
    expect(ports('triggered')).toBe('midi:midi:input params:param:input mod:param:output');
    expect(ports('midi-transformer')).toBe('in:midi:input params:param:input out:midi:output');
    // the arp also sends its steps as MIDI notes (requested 2026-12-13)
    expect(ports('sequencer')).toBe('midi:midi:input params:param:input mod:param:output out:midi:output');
    const rig = defaultRig(), ms: Record<string, number | null> = { reverb: 3, saturator: 5, mixer: 2 };
    rig.nodes.push(patchNode('mi', MIDI_INPUT, 'MIDI input', 0, 300, MIDI_INPUT_PORTS), patchNode('tf', 'modulators/midi_transformer', 'MIDI transformer', 230, 300, modulePorts('midi-transformer')),
      patchNode('sine', 'producers/sine', 'Sine', 460, 300, modulePorts('producer')), patchNode('env', 'modulators/envelope', 'Envelope', 460, 400, modulePorts('triggered')),
      patchNode('lfo', 'modulators/synth_lfo', 'LFO', 0, 500, modulePorts('modulator')));
    rig.edges.push(audioCable('m1', 'mi', 'tf'), { ...audioCable('m2', 'tf', 'sine', 'midi') }, { ...audioCable('m3', 'mi', 'env', 'midi') }, audioCable('a1', 'sine', 'mixer', 'in3'),
      paramCable('p1', 'lfo', 'tf', [{ param: 'delay', amount: 0.5 }]), paramCable('p2', 'env', 'sine', [{ param: 'cents', amount: 0.2 }]));
    expect(validate(rig)).toBeNull();
    expect(['m1', 'm2', 'm3', 'a1', 'p1'].map((id) => cableType(rig, rig.edges.find((e) => e.id === id)!))).toEqual(['midi', 'midi', 'midi', 'audio', 'param']);
    // a producer adds no path from the input: the delay is the input's
    expect(chainDelay(rig, (id) => ms[id] ?? null)).toBe(7);
    const crossed = clone(rig);
    crossed.edges.push(audioCable('x', 'sine', 'tf'));
    expect(validate(crossed)).toContain('joins a audio port to an input of type midi');
  });
});
