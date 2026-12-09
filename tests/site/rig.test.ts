import { describe, expect, test } from 'bun:test';
import { INPUT, MIDI_INPUT, MIDI_OUTPUT, OUTPUT, validate } from '../../src/ui/patch/model.ts';
import { defaultRig } from '../../site/rig/default.ts';

// requested 2026-12-08 (plans/2026-12-08_21-49_hero-rig-workflow.md R4)
describe('the default rig', () => {
  test('input into reverb and saturator, both into the mixer, the mixer into the output at the bottom', () => {
    const rig = defaultRig();
    expect(rig.nodes.map((n) => n.type)).toEqual([INPUT, 'effects/reverb', 'effects/adaa_saturate', 'utilities/mixer', OUTPUT, MIDI_INPUT, MIDI_OUTPUT]);
    expect(rig.edges.map((e) => `${e.source.node}>${e.target.node}.${e.target.port}`)).toEqual(['input>reverb.in', 'input>saturator.in', 'reverb>mixer.in1', 'saturator>mixer.in2', 'mixer>output.in']);
    expect(validate(rig)).toBeNull();
    expect(Math.max(...rig.nodes.map((n) => n.y))).toBe(rig.nodes.find((n) => n.type === OUTPUT)!.y);
  });

  test('the inputs and the MIDI output start on the remembered choices', () => {
    const rig = defaultRig('rec:keys', 'demo:phrase', 'midi-out:x');
    expect([rig.nodes[0]!.data.source, rig.nodes.find((n) => n.type === MIDI_INPUT)!.data.source, rig.nodes.find((n) => n.type === MIDI_OUTPUT)!.data.device]).toEqual(['rec:keys', 'demo:phrase', 'midi-out:x']);
  });
});
