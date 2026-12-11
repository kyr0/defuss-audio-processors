/** The volume shaper's curve editor in its view (src/ui/effects/volume_shaper.tsx, src/ui/curve-editor.tsx; plans/01 A2)
 * on happy-dom: an edit reaches the host as the custom shape's events in order and is kept for a host's start
 * (sequenceOf) and a saved patch (the curve option), and a restored curve takes the editor's place. */
import { describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import { curveShape, type Curve } from '../../src/curve.ts';
import { customShape } from '../../src/effects/volume_shaper.ts';
import { announceInput, announcePlay, announceStop, bindModuleView, sequenceOf } from '../../src/ui/bind.ts';
import { foldInput } from '../../src/ui/custom-shape.tsx';
import { factoryShape } from '../../src/ui/curve-edit.ts';
import * as view from '../../src/ui/effects/volume_shaper.tsx';
import * as lfoView from '../../src/ui/modulators/synth_lfo.tsx';
import { customShape as lfoShape } from '../../src/modulators/synth_lfo.ts';
import { ModuleView } from '../../src/ui/module-view.tsx';
import { html } from '../../site/ssr.ts';

const pairs = (c: Curve) => { const { points, smooth } = curveShape(c); return customShape(points, 0, smooth).map(({ param, value }) => ({ param, value })); };

describe('the volume shaper\'s curve editor', () => {
  test('an arrow key moves the first point: the host hears the custom shape in order, and the view keeps it for a start and a saved patch; a restored curve replaces it', () => {
    const window = new Window(), root = window.document.createElement('div');
    root.innerHTML = html(ModuleView({ spec: view.processor.spec, id: 'vs', extras: view.Figures() }));
    window.document.body.appendChild(root);
    const names = ['HTMLInputElement', 'HTMLSelectElement', 'Event', 'document', 'ResizeObserver'] as const;
    const saved = Object.fromEntries(names.map((n) => [n, (globalThis as Record<string, unknown>)[n]]));
    Object.assign(globalThis, Object.fromEntries(names.map((n) => [n, (window as unknown as Record<string, unknown>)[n]])));
    try {
      const sent: [string, number][] = [];
      const binding = bindModuleView(root as unknown as HTMLElement, { set: (name, value) => sent.push([name, value]), send: () => undefined });
      binding.attach(view.bind);
      const canvas = root.querySelector('[data-curve-graph]')!;
      canvas.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowUp' }));
      const moved = factoryShape('duck');
      moved.points[0]!.y = 0.05;
      expect(sequenceOf(root as unknown as HTMLElement)).toEqual(pairs(moved));
      expect(sent.map(([param, value]) => ({ param, value }))).toEqual(pairs(moved));
      expect(sent.at(-1)).toEqual(['shape', 5]);
      const option = (root as unknown as HTMLElement).querySelector<HTMLInputElement>('[data-option="curve"]')!;
      expect((JSON.parse(option.value) as Curve).points[0]!.y).toBe(0.05);
      expect(Object.keys(binding.params())).not.toContain('customIndex'); // a sequence is not a parameter
      option.value = JSON.stringify(factoryShape('triangle'));
      option.dispatchEvent(new window.Event('dap-restore') as unknown as Event);
      expect(sequenceOf(root as unknown as HTMLElement)).toEqual(pairs(factoryShape('triangle')));
      expect(root.querySelectorAll('[data-curve-points] tbody tr').length).toBe(2);
    } finally { Object.assign(globalThis, saved); }
  });

  test('the LFO\'s view sends its own custom shape: an edit ends on selecting shape 6', () => {
    const window = new Window(), root = window.document.createElement('div');
    root.innerHTML = html(ModuleView({ spec: lfoView.processor.spec, id: 'lfo', extras: lfoView.Figures() }));
    window.document.body.appendChild(root);
    const names = ['HTMLInputElement', 'HTMLSelectElement', 'Event', 'document', 'ResizeObserver'] as const;
    const saved = Object.fromEntries(names.map((n) => [n, (globalThis as Record<string, unknown>)[n]]));
    Object.assign(globalThis, Object.fromEntries(names.map((n) => [n, (window as unknown as Record<string, unknown>)[n]])));
    try {
      const sent: [string, number][] = [];
      bindModuleView(root as unknown as HTMLElement, { set: (name, value) => sent.push([name, value]), send: () => undefined }).attach(lfoView.bind);
      root.querySelector('[data-curve-graph]')!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown' }));
      // the triangle's first point sits at 0, where the arrow holds it: the edit is sent all the same, as a whole shape
      const { points, smooth } = curveShape(factoryShape('triangle'));
      expect(sent.at(-1)).toEqual(['shape', 6]);
      expect(sent.length).toBe(lfoShape(points, 0, smooth).length);
    } finally { Object.assign(globalThis, saved); }
  });

  test('playback: dap-play draws the cursor at the cycle\'s phase, dap-stop removes it; dap-input draws the ghost; the graph collapses', () => {
    const window = new Window(), root = window.document.createElement('div');
    root.innerHTML = html(ModuleView({ spec: view.processor.spec, id: 'vs', extras: view.Figures() }));
    window.document.body.appendChild(root);
    const names = ['HTMLInputElement', 'HTMLSelectElement', 'Event', 'CustomEvent', 'document', 'ResizeObserver'] as const;
    const saved = Object.fromEntries(names.map((n) => [n, (globalThis as Record<string, unknown>)[n]]));
    Object.assign(globalThis, Object.fromEntries(names.map((n) => [n, (window as unknown as Record<string, unknown>)[n]])));
    try {
      const el = root as unknown as HTMLElement, binding = bindModuleView(el, { set: () => undefined, send: () => undefined });
      binding.attach(view.bind);
      // the knobs' inputs as the knob runtime leaves them (happy-dom has none): bpm 120, a beat per cycle, phase 0.25
      for (const [name, value] of [['bpm', '120'], ['division', '2'], ['phase', '0.25']]) el.querySelector<HTMLInputElement>(`[data-param="${name}"]`)!.value = value!;
      expect(binding.params()).toMatchObject({ bpm: 120, division: 2, phase: 0.25 });
      const graph = el.querySelector<HTMLElement>('[data-curve-graph]')!;
      announcePlay(el, { context: { currentTime: 10.25 }, start: 10 }); // half a beat in, plus the phase
      expect(graph.dataset.cursor).toBe('0.7500');
      announceStop(el);
      expect(graph.dataset.cursor).toBeUndefined();
      announceInput(el, { channels: [new Float32Array(48000)], sampleRate: 48000 });
      expect(graph.dataset.ghost).toBe('128');
      const toggle = el.querySelector<HTMLButtonElement>('[data-curve-collapse]')!;
      toggle.click();
      expect([toggle.getAttribute('aria-expanded'), el.querySelector<HTMLElement>('[data-curve-body]')!.hidden, el.querySelectorAll('.knob').length > 0]).toEqual(['false', true, true]);
    } finally { Object.assign(globalThis, saved); }
  });
  test('foldInput: a click on every beat lands in the bin of its phase; the loudest bin is 1; no free phase, no ghost', () => {
    const rate = 1000, x = new Float32Array(4 * rate);
    for (let beat = 0; beat < 8; beat++) x[Math.round(beat * 0.5 * rate)] = 0.5; // 120 BPM: a beat every 0.5 s
    const bins = foldInput({ channels: [x], sampleRate: rate }, (s) => s * 2 + 0.25, 8)!;
    expect([...bins]).toEqual([0, 0, 1, 0, 0, 0, 0, 0]);
    expect(foldInput({ channels: [x], sampleRate: rate }, () => null)).toBeNull();
  });
});

