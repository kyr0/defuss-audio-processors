import { describe, expect, test } from 'bun:test';
import { adaaSaturate } from '../../src/effects/adaa_saturate.ts';
import { reverb } from '../../src/effects/reverb.ts';
import { sidechainCompressor } from '../../src/effects/sidechain_compressor.ts';
import { onepoleFilter } from '../../src/filters/onepole_filter.ts';
import { synthLfo } from '../../src/modulators/synth_lfo.ts';
import { renderRack } from '../../src/rack.ts';
import { paramRange } from '../../src/ui/knob.tsx';
import { audioCable, INPUT, INPUT_PORTS, MIDI_INPUT, MIDI_INPUT_PORTS, modulePorts, OUTPUT, OUTPUT_PORTS, paramCable, patchNode, type ModuleKind, type PatchDoc, type PatchEdge, type PatchModule, type PatchNode } from '../../src/ui/patch/model.ts';
import { patchToRack } from '../../src/ui/patch/to-rack.ts';
import { mixer } from '../../src/utilities/mixer.ts';
import { noise, same, SR } from '../dsp.ts';

const KINDS: Record<string, ModuleKind> = {
  'effects/reverb': 'effect', 'effects/adaa_saturate': 'effect', 'filters/onepole_filter': 'effect', 'utilities/mixer': 'mix',
  'modulators/synth_lfo': 'modulator', 'effects/sidechain_compressor': 'keyed', 'analysis/loudness_meter': 'meter', 'recorders/sample': 'recorder',
};
const modules = new Map<string, PatchModule>(Object.entries(KINDS).map(([path, kind]) => [path, { path, label: path, group: '', kind, icon: '' }]));
const processors = {
  'effects/reverb': reverb, 'effects/adaa_saturate': adaaSaturate, 'filters/onepole_filter': onepoleFilter, 'modulators/synth_lfo': synthLfo,
  'effects/sidechain_compressor': sidechainCompressor, 'utilities/mixer': mixer,
};
const module = (id: string, path: string, data: Record<string, unknown> = {}) => patchNode(id, path, id, 0, 0, modulePorts(KINDS[path]!), data);
const patch = (nodes: PatchNode[], edges: PatchEdge[]): PatchDoc => ({
  schemaVersion: 1, id: 'p', title: 'p', groups: [],
  nodes: [patchNode('in', INPUT, 'Input', 0, 0, INPUT_PORTS, { source: 'default' }), patchNode('out', OUTPUT, 'Output', 0, 0, OUTPUT_PORTS, { muted: false }), ...nodes],
  edges,
});
const input = [noise(SR / 2, 1, 0.3), noise(SR / 2, 2, 0.3)];

describe('a v1 patch as a rack', () => {
  test('the default rig: two effects summed by the mixer give the sum of their renders, bit for bit; MIDI nodes are left out, a parameter the module lacks is ignored', async () => {
    const doc = patch(
      [module('reverb', 'effects/reverb', { params: { decay: 2, gone: 1 } }), module('sat', 'effects/adaa_saturate'), module('mixer', 'utilities/mixer'),
        patchNode('midi', MIDI_INPUT, 'MIDI input', 0, 0, MIDI_INPUT_PORTS, { source: 'none' })],
      [audioCable('e1', 'in', 'reverb'), audioCable('e2', 'in', 'sat'), audioCable('e3', 'reverb', 'mixer', 'in1'), audioCable('e4', 'sat', 'mixer', 'in2'), audioCable('e5', 'mixer', 'out')],
    );
    const { doc: rack, omitted } = patchToRack(doc, modules, processors);
    expect(omitted).toEqual(['midi: a MIDI input makes no audio']);
    const out = await renderRack(rack, { sampleRate: SR, processors, input });
    const r = await reverb.render({ sampleRate: SR, input, params: { decay: 2 } }), s = await adaaSaturate.render({ sampleRate: SR, input });
    for (let c = 0; c < 2; c++) expect(same(out[c]!, Float32Array.from(r[c]!, (v, i) => v + s[c]![i]!))).toBe(true);
  });

  test('a parameter cable moves the knob in its scale by its amount, as render with that modulation one 64-frame step later', async () => {
    const doc = patch([module('lfo', 'modulators/synth_lfo', { params: { frequency: 3, sync: 0 } }), module('lp', 'filters/onepole_filter', { params: { cutoff: 800 } })],
      [audioCable('e1', 'in', 'lp'), audioCable('e2', 'lp', 'out'), paramCable('p1', 'lfo', 'lp', [{ param: 'cutoff', amount: -0.6 }])]);
    const { doc: rack } = patchToRack(doc, modules, processors);
    expect(rack.mod).toEqual([{ from: 'lfo', channel: 0, to: 'lp', param: 'cutoff', amount: -0.6, range: paramRange(onepoleFilter.spec.params[1]!) }]);
    const out = await renderRack(rack, { sampleRate: SR, processors, input });
    const [lfo] = await synthLfo.render({ sampleRate: SR, frames: SR / 2, params: { frequency: 3, sync: 0 } });
    // the rack steps a cable once per 64 frames with the value of the frame before the step; render with the cable's
    // value at the end of each step, so the same steps come from the signal one step later
    const signal = Float32Array.from(lfo!, (_, i) => (i >= 64 ? -0.6 * lfo![i - 64]! : 0));
    const want = await onepoleFilter.render({ sampleRate: SR, input, params: { cutoff: 800 }, modulation: { cutoff: { signal, range: paramRange(onepoleFilter.spec.params[1]!) } } });
    for (let c = 0; c < 2; c++) expect(same(out[c]!, want[c]!)).toBe(true);
  });

  test('a module switched off plays its input; a muted output plays silence', async () => {
    const off = patch([module('sat', 'effects/adaa_saturate', { power: false })], [audioCable('e1', 'in', 'sat'), audioCable('e2', 'sat', 'out')]);
    const dry = await renderRack(patchToRack(off, modules, processors).doc, { sampleRate: SR, processors, input });
    for (let c = 0; c < 2; c++) expect(same(dry[c]!, input[c]!)).toBe(true);
    const muted = { ...off, nodes: off.nodes.map((n) => (n.type === OUTPUT ? { ...n, data: { muted: true } } : n)) };
    const silent = await renderRack(patchToRack(muted, modules, processors).doc, { sampleRate: SR, processors, input });
    expect(silent.every((x) => x.every((v) => v === 0))).toBe(true);
  });

  test('a key cable keeps its port; a meter passes its input on', () => {
    const doc = patch([module('duck', 'effects/sidechain_compressor'), module('meter', 'analysis/loudness_meter')],
      [audioCable('e1', 'in', 'duck'), audioCable('e2', 'in', 'duck', 'key'), audioCable('e3', 'duck', 'meter'), audioCable('e4', 'meter', 'out')]);
    const { doc: rack } = patchToRack(doc, modules, processors);
    expect(rack.audio).toContainEqual({ from: 'input', to: 'duck', port: 'key' });
    expect(rack.nodes).toContainEqual({ id: 'meter', kind: 'gain', gain: 1 });
  });

  test('what a rack cannot play is refused with the reason', () => {
    const recorder = patch([module('rec', 'recorders/sample')], [audioCable('e1', 'in', 'rec'), audioCable('e2', 'rec', 'out')]);
    expect(() => patchToRack(recorder, modules, processors)).toThrow('a recorder plays its store');
    const mono = patch([module('mixer', 'utilities/mixer', { params: { mode: 1 } })], [audioCable('e1', 'in', 'mixer', 'in1'), audioCable('e2', 'mixer', 'out')]);
    expect(() => patchToRack(mono, modules, processors)).toThrow('mixer');
    const unknown = patch([module('x', 'effects/reverb')], []);
    expect(() => patchToRack(unknown, new Map(), processors)).toThrow('no module effects/reverb');
  });
});
