/** The hero's default rig (plans/2026-12-08_21-49_hero-rig-workflow.md R4, requested 2026-12-08): the input into a
 * reverb and a saturator side by side, both into a mixer, the mixer into the output at the bottom.
 * VERIFIED: tests/site/rig.test.ts. */
import { audioCable, INPUT, INPUT_PORTS, modulePorts, OUTPUT, OUTPUT_PORTS, patchNode, type PatchDoc } from 'defuss-audio-processors/ui/patch/model';

export function defaultRig(source = 'default'): PatchDoc {
  return {
    schemaVersion: 1, id: 'rig', title: 'Guitar rig', groups: [],
    nodes: [
      patchNode('input', INPUT, 'Input', 0, 70, INPUT_PORTS, { source }, true),
      patchNode('reverb', 'effects/reverb', 'Reverb', 230, 0, modulePorts('effect')),
      patchNode('saturator', 'effects/adaa_saturate', 'Saturator', 230, 160, modulePorts('effect')),
      patchNode('mixer', 'utilities/mixer', 'Mixer', 460, 40, modulePorts('mix')),
      patchNode('output', OUTPUT, 'Output', 500, 262, OUTPUT_PORTS, { muted: false }, true),
    ],
    edges: [audioCable('e1', 'input', 'reverb'), audioCable('e2', 'input', 'saturator'), audioCable('e3', 'reverb', 'mixer', 'in1'), audioCable('e4', 'saturator', 'mixer', 'in2'), audioCable('e5', 'mixer', 'output')],
  };
}
