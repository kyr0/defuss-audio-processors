import { describe, expect, test } from 'bun:test';
import { INPUT, MIDI_INPUT, MIDI_OUTPUT, OUTPUT, validate } from '../../src/ui/patch/model.ts';
import { defaultRig } from '../../site/rig/default.ts';
import { catalog, rigModules } from '../../site/catalog.ts';
import { join } from 'node:path';

// requested 2026-12-08 (plans/2026-12-08_21-49_hero-rig-workflow.md R4)
describe('the default rig', () => {
  test('input into reverb and saturator, both into the mixer, the mixer into the output at the bottom', () => {
    const rig = defaultRig();
    expect(rig.nodes.map((n) => n.type)).toEqual([INPUT, 'effects/reverb', 'effects/adaa_saturate', 'utilities/mixer', OUTPUT, MIDI_INPUT, MIDI_OUTPUT]);
    expect(rig.edges.map((e) => `${e.source.node}>${e.target.node}.${e.target.port}`)).toEqual(['input>reverb.in', 'input>saturator.in', 'reverb>mixer.in1', 'saturator>mixer.in2', 'mixer>output.in']);
    expect(validate(rig)).toBeNull();
    expect(Math.max(...rig.nodes.map((n) => n.y))).toBe(rig.nodes.find((n) => n.type === OUTPUT)!.y);
  });

  // requested 2026-12-09 (plans/2026-12-09_22-58_midi-producers-transformer.md R1, D4)
  test('the palette offers every producer and the modulators MIDI starts, and the MIDI transformer', async () => {
    const root = join(import.meta.dir, '../..'), modules = rigModules(await catalog(root, (path) => import(join(root, 'src', `${path}.ts`))));
    const kinds = Object.fromEntries(modules.filter((m) => ['producer', 'triggered', 'sequencer', 'midi-transformer'].includes(m.kind)).map((m) => [m.path, `${m.kind} ${m.group}`]));
    expect(kinds).toEqual({
      // and the drum machines (requested 2026-12-12: the 808 and 909 as producers that receive MIDI), and the synths
      // (requested 2026-12-12: every defuss-va-synth instrument as a producer), and the LM-1 (requested 2026-12-12)
      // and the arp, which also sends its steps as MIDI notes (requested 2026-12-13)
      'producers/arp': 'sequencer Producers', 'producers/dm808': 'producer Producers', 'producers/dm909': 'producer Producers', 'producers/jl8000': 'producer Producers', 'producers/la303': 'producer Producers', 'producers/lm1': 'producer Producers', 'producers/ls101': 'producer Producers', 'producers/noise': 'producer Producers', 'producers/parameter_producer': 'triggered Producers', 'producers/sample_source': 'producer Producers',
      'producers/saw': 'producer Producers', 'producers/sine': 'producer Producers', 'producers/square': 'producer Producers', 'producers/triangle': 'producer Producers', 'producers/vaccine_b': 'producer Producers',
      'modulators/envelope': 'triggered Modulators', 'modulators/trigger_random': 'triggered Modulators', 'modulators/midi_transformer': 'midi-transformer Modulators',
    });
  });

  test('the inputs and the MIDI output start on the remembered choices', () => {
    const rig = defaultRig('rec:keys', 'demo:phrase', 'midi-out:x');
    expect([rig.nodes[0]!.data.source, rig.nodes.find((n) => n.type === MIDI_INPUT)!.data.source, rig.nodes.find((n) => n.type === MIDI_OUTPUT)!.data.device]).toEqual(['rec:keys', 'demo:phrase', 'midi-out:x']);
  });
});
