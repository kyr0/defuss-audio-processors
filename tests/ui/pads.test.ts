import { describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import { bindSteps, bindXYPad, Steps, XYPad } from '../../src/ui/pads.tsx';
import { html } from '../../site/ssr.ts';

/** The markup in a fresh happy-dom document, as the page holds it. */
function mount(markup: string) {
  const window = new Window(), root = window.document.createElement('div');
  root.innerHTML = markup;
  window.document.body.appendChild(root);
  return { window, root: root as unknown as HTMLElement };
}
const key = (window: Window, el: Element, k: string, shift = false) => el.dispatchEvent(new window.KeyboardEvent('keydown', { key: k, shiftKey: shift, bubbles: true }) as never);

// requested 2026-12-08: the XY control as a reusable component
describe('XY pad', () => {
  test('renders on the server: four corners and a slider dot', () => {
    const markup = html(XYPad({ label: 'Vowel position', corners: ['A', 'I', 'U', 'O'] }));
    expect(markup).toContain('aria-label="Vowel position"');
    expect([...markup.matchAll(/data-corner="(\w+)">(\w*)</g)].map((m) => `${m[1]}:${m[2]}`)).toEqual(['bl:A', 'br:I', 'tl:U', 'tr:O']);
  });

  test('the arrows move the dot by 2% of the range, 0.5% with Shift, on any parameters and ranges', () => {
    const { window, root } = mount(html(XYPad({ label: 'Cutoff and resonance' })));
    const sent: [string, number][] = [];
    const update = bindXYPad(root, (n, v) => sent.push([n, v]), { x: 'cutoff', y: 'q', xRange: [20, 20020], yRange: [0, 10] });
    update({ cutoff: 10020, q: 5 });
    const dot = root.querySelector('.dap-xy-dot')!;
    expect((dot as HTMLElement).style.left).toBe('50%');
    key(window, dot, 'ArrowRight');
    key(window, dot, 'ArrowUp', true);
    expect(sent[0]![0]).toBe('cutoff');
    expect(sent[0]![1]).toBeCloseTo(10420, 6);
    expect(sent[1]![0]).toBe('q');
    expect(sent[1]![1]).toBeCloseTo(5.05, 9);
  });

  test('corner labels follow the parameters when the options say how', () => {
    const { root } = mount(html(XYPad({ label: 'Vowel position' })));
    const update = bindXYPad(root, () => undefined, { corners: (p) => (p.style ? ['A', 'O', 'I', 'E'] : ['A', 'I', 'U', 'O']) });
    update({ x: 0.5, y: 0.5, style: 1 });
    expect([...root.querySelectorAll('.dap-xy-corner')].map((c) => c.textContent).join('')).toBe('AOIE');
  });
});

describe('step grid', () => {
  test('renders one slider per step; Enter toggles a step, the update dims steps past the count', () => {
    const { window, root } = mount(html(Steps({ count: 4 })));
    const sent: [string, number][] = [];
    const update = bindSteps(root, (n, v) => sent.push([n, v]));
    update({ step1: 0, step2: 1, steps: 3 });
    const bars = [...root.querySelectorAll('.dap-step')];
    expect(bars.length).toBe(4);
    key(window, bars[0]!, 'Enter');
    key(window, bars[1]!, 'Enter');
    expect(sent).toEqual([['step1', 1], ['step2', 0]]);
    expect(bars.map((b) => b.hasAttribute('data-off'))).toEqual([false, false, false, true]);
  });
});
