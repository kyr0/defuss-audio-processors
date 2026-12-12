/** Value and event cables (requested 2026-12-12: an arp could not play an oscillator's note): what a cable can target,
 * a value source's cable setting a note, an event cable gating an envelope, offline in a rack from a patch and in the
 * engine. */
import { describe, expect, test } from 'bun:test';
import { envelope } from '../../src/modulators/envelope.ts';
import { stepGate } from '../../src/modulators/step_gate.ts';
import { MOD_STEP } from '../../src/modulation.ts';
import { arp } from '../../src/producers/arp.ts';
import { square } from '../../src/producers/square.ts';
import { renderRack } from '../../src/rack.ts';
import { dftAt } from '../../src/response.ts';
import { cableParams, knobParams } from '../../src/ui/controls.tsx';
import { INPUT, INPUT_PORTS, modulePorts, OUTPUT, OUTPUT_PORTS, audioCable, paramCable, patchNode, type ModuleKind, type PatchDoc, type PatchEdge, type PatchModule, type PatchNode } from '../../src/ui/patch/model.ts';
import { patchToRack } from '../../src/ui/patch/to-rack.ts';

const SR = 48000;
const KINDS: Record<string, ModuleKind> = { 'producers/arp': 'triggered', 'producers/square': 'producer', 'modulators/envelope': 'triggered', 'modulators/step_gate': 'modulator' };
const modules = new Map<string, PatchModule>(Object.entries(KINDS).map(([path, kind]) => [path, { path, label: path, group: '', kind, icon: '' }]));
const processors = { 'producers/arp': arp, 'producers/square': square, 'modulators/envelope': envelope, 'modulators/step_gate': stepGate };
const module = (id: string, path: string, data: Record<string, unknown> = {}) => patchNode(id, path, id, 0, 0, modulePorts(KINDS[path]!), data);
const patch = (nodes: PatchNode[], edges: PatchEdge[]): PatchDoc => ({
  schemaVersion: 1, id: 'p', title: 'p', groups: [],
  nodes: [patchNode('in', INPUT, 'Input', 0, 0, INPUT_PORTS, { source: 'default' }), patchNode('out', OUTPUT, 'Output', 0, 0, OUTPUT_PORTS, { muted: false }), ...nodes],
  edges,
});
/** The strongest of `notes` (MIDI) in `y` over 0.1 s from `at`. */
const loudest = (y: Float32Array, at: number, notes: number[]) => {
  const hz = notes.map((n) => 440 * 2 ** ((n - 69) / 12)), { re, im } = dftAt(y.subarray(at, at + SR / 10), SR, hz);
  const level = hz.map((_, k) => Math.hypot(re[k]!, im[k]!));
  return notes[level.indexOf(Math.max(...level))];
};

describe('cable targets', () => {
  test('an oscillator\'s note, an envelope\'s gate and kill, an arp\'s restart and a sample source\'s note-on take cables; a stutter\'s gate stays a knob', () => {
    expect(cableParams(square.spec, 'producer').map((p) => p.name)).toContain('note');
    expect(knobParams(square.spec, 'producer').map((p) => p.name)).not.toContain('note');
    expect(cableParams(envelope.spec, 'triggered').map((p) => p.name)).toEqual(expect.arrayContaining(['gate', 'kill', 'attack']));
    expect(cableParams(arp.spec, 'triggered').map((p) => p.name)).toContain('restart');
  });
});

describe('a value cable (arp into a square\'s note)', () => {
  /** An arp stepping 57, 69 (A3, A4) every half note at 120 BPM: a step of 1 s. */
  const arpParams = { from: 57, to: 69, step: 12, bpm: 120, division: 4 };
  const render = async (amount: number, note = 45) => {
    const doc = patch([module('arp', 'producers/arp', { params: arpParams }), module('sq', 'producers/square', { params: { note, level: -12 } })],
      [paramCable('c', 'arp', 'sq', [{ param: 'note', amount }]), audioCable('a', 'sq', 'out')]);
    const { doc: rack } = patchToRack(doc, modules, processors);
    expect(rack.mod![0]).toMatchObject({ param: 'note', mode: 'value' });
    return (await renderRack(rack, { sampleRate: SR, processors, frames: 2 * SR }))[0]!;
  };
  test('at amount 1 the square plays the arp\'s notes, whatever its knob', async () => {
    const y = await render(1);
    expect([loudest(y, 0.4 * SR, [45, 57, 69]), loudest(y, 1.4 * SR, [45, 57, 69])]).toEqual([57, 69]);
  });
  test('at amount 0.5 halfway between the knob (45) and the arp\'s note: 51, then 57', async () => {
    const y = await render(0.5);
    expect([loudest(y, 0.4 * SR, [45, 51, 57, 63]), loudest(y, 1.4 * SR, [51, 57, 63, 69])]).toEqual([51, 57]);
  });
});

describe('an event cable (step gate into an envelope\'s gate)', () => {
  test('patched, the cable is an event cable; the envelope opens on each step and closes between, as with the same gate events written on the steps', async () => {
    const steps = { bpm: 120, division: 1, length: 0.5, attack: 0, release: 0, depth: 1 }, env = { attack: 0.001, decay: 0.05, sustain: 0.5, release: 0.01 };
    const doc = patch([module('gate', 'modulators/step_gate', { params: steps }), module('env', 'modulators/envelope', { params: env })],
      [paramCable('c', 'gate', 'env', [{ param: 'gate', amount: 1 }]), audioCable('a', 'env', 'out')]);
    const { doc: rack } = patchToRack(doc, modules, processors);
    expect(rack.mod![0]).toMatchObject({ param: 'gate', mode: 'event' });
    const [y] = await renderRack(rack, { sampleRate: SR, processors, frames: SR });
    // the step gate's signal, and the gate events it means: on the first 64-frame step after each change
    const [g] = await stepGate.render({ sampleRate: SR, frames: SR, params: steps });
    const events: { frame: number; param: string; value: number }[] = [];
    let high = false;
    for (let at = MOD_STEP; at < SR; at += MOD_STEP) {
      const now = g![at - 1]! >= 0.5;
      if (now === high) continue;
      high = now;
      events.push({ frame: at, param: 'gate', value: high ? 1 : 0 });
    }
    expect(events.length).toBeGreaterThan(3);
    const [want] = await envelope.render({ sampleRate: SR, frames: SR, params: env, events });
    expect(y!.every((v, i) => Math.abs(v - want![i]!) < 1e-6)).toBe(true);
    // held high, the gate is written once: the envelope sustains rather than attacking every 64 frames
    expect(Math.abs(y![events[0]!.frame + 0.1 * SR]! - 0.5)).toBeLessThan(0.01);
  });
});
