/** The hero's default rig (plans/2026-12-08_21-49_hero-rig-workflow.md R4, requested 2026-12-08): the input into a
 * reverb and a saturator side by side, both into a mixer, the mixer into the output at the bottom; and a MIDI input
 * and a MIDI output (plans/2026-12-09_17-05_recorders.md D4), not joined, for a MIDI recorder or a cable between them.
 * VERIFIED: tests/site/rig.test.ts. */
import { audioCable, heightFor, INPUT, INPUT_PORTS, MIDI_INPUT, MIDI_INPUT_PORTS, MIDI_OUTPUT, MIDI_OUTPUT_PORTS, modulePorts, OUTPUT, OUTPUT_PORTS, patchNode, type PatchDoc } from 'defuss-audio-processors/ui/patch/model';

/** `source`, `midiIn`, `midiOut`: the inputs and output the user chose last. */
export function defaultRig(source = 'default', midiIn = 'none', midiOut = 'none'): PatchDoc {
  return {
    schemaVersion: 1, id: 'rig', title: 'Guitar rig', groups: [],
    nodes: [
      patchNode('input', INPUT, 'Input', 0, 0, INPUT_PORTS, { source }),
      patchNode('reverb', 'effects/reverb', 'Reverb', 230, 0, modulePorts('effect')),
      patchNode('saturator', 'effects/adaa_saturate', 'Saturator', 230, 160, modulePorts('effect')),
      patchNode('mixer', 'utilities/mixer', 'Mixer', 460, 40, modulePorts('mix')),
      patchNode('output', OUTPUT, 'Output', 500, 300, OUTPUT_PORTS, { muted: false }),
      // below the input in its column, so the rig keeps its width and nearly its height, and the hero's fit stays above
      // the zoom at which the workflow stops showing a node's controls (defuss-shadcn's CARD_ZOOM, 0.55); the sizes are
      // the editor's for a new MIDI node (src/ui/patch/editor.ts)
      { ...patchNode('midi-input', MIDI_INPUT, 'MIDI input', 0, 150, MIDI_INPUT_PORTS, { source: midiIn }), width: 210, height: heightFor(MIDI_INPUT_PORTS) + 10 },
      { ...patchNode('midi-output', MIDI_OUTPUT, 'MIDI output', 0, 300, MIDI_OUTPUT_PORTS, { device: midiOut }), width: 210, height: heightFor(MIDI_OUTPUT_PORTS) + 10 },
    ],
    edges: [audioCable('e1', 'input', 'reverb'), audioCable('e2', 'input', 'saturator'), audioCable('e3', 'reverb', 'mixer', 'in1'), audioCable('e4', 'saturator', 'mixer', 'in2'), audioCable('e5', 'mixer', 'output')],
  };
}
