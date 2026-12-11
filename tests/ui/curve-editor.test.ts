/** The volume shaper's curve editor in its view (src/ui/effects/volume_shaper.tsx, src/ui/curve-editor.tsx; plans/01 A2)
 * on happy-dom: an edit reaches the host as the custom shape's events in order and is kept for a host's start
 * (sequenceOf) and a saved patch (the curve option), and a restored curve takes the editor's place. */
import { describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import { curveShape, type Curve } from '../../src/curve.ts';
import { customShape } from '../../src/effects/volume_shaper.ts';
import { bindModuleView, sequenceOf } from '../../src/ui/bind.ts';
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
});
