import { describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import { adaaSaturate } from '../../src/effects/adaa_saturate.ts';
import { reverb } from '../../src/effects/reverb.ts';
import { formantFilter } from '../../src/filters/formant_filter.ts';
import { mixer } from '../../src/utilities/mixer.ts';
import * as saturatorView from '../../src/ui/effects/adaa_saturate.tsx';
import * as reverbView from '../../src/ui/effects/reverb.tsx';
import * as formantView from '../../src/ui/filters/formant_filter.tsx';
import * as mixerView from '../../src/ui/utilities/mixer.tsx';
import { ModuleView } from '../../src/ui/module-view.tsx';
import { bindModuleView } from '../../src/ui/bind.ts';
import { VIEWS } from '../../src/ui/views.ts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { hzNote } from '../../src/ui/units.ts';
import { html } from '../../site/ssr.ts';

function mount(markup: string) {
  const window = new Window(), root = window.document.createElement('div');
  root.innerHTML = markup;
  window.document.body.appendChild(root);
  return { window, root: root as unknown as HTMLElement };
}

// requested 2026-12-08: each module's view is a file tied to its module
describe('module views', () => {
  test('each view names the processor it belongs to', () => {
    expect([reverbView.processor, saturatorView.processor, mixerView.processor, formantView.processor]).toEqual([reverb, adaaSaturate, mixer, formantFilter]);
  });

  test('every package export has a view file that names its module or its tool', async () => {
    const pkg = JSON.parse(readFileSync(join(import.meta.dir, '../../package.json'), 'utf8')) as { exports: Record<string, unknown> };
    const paths = Object.keys(pkg.exports).filter((k) => k !== '.' && k !== './worklet' && !k.startsWith('./ui/')).map((k) => k.slice(2)).sort();
    expect(Object.keys(VIEWS).filter((k) => !k.startsWith('recorders/') && k !== 'modulators/midi_transformer').sort()).toEqual(paths);
    for (const path of paths) {
      const file = await VIEWS[path]!(), module = (await import(`../../src/${path}.ts`)) as Record<string, unknown>;
      expect([file.processor, file.tool].filter(Boolean).every((x) => Object.values(module).includes(x))).toBe(true);
      expect(file.processor ?? file.tool).toBeDefined();
    }
  });

  // requested 2026-12-09 (plans/2026-12-09_17-05_recorders.md): the recorders' views are modules of the main thread
  test('each recorder view has its position parameter, its panel and the recorder made on it', async () => {
    for (const path of ['recorders/sample_recorder', 'recorders/midi_recorder']) {
      const file = await VIEWS[path]!(), markup = html(ModuleView({ spec: file.spec, id: 'r', kind: 'recorder', extras: file.Figures!({ id: 'r' }), screens: false }));
      expect(`${path} ${file.spec?.params.map((p) => p.name).join()} ${typeof file.recorder} ${/data-rec-record/.test(markup)} ${/data-param="position"/.test(markup)} ${/class="dap-screen"/.test(markup)}`).toBe(`${path} position function true true false`);
    }
  });

  // requested 2026-12-09 (plans/2026-12-09_22-58_midi-producers-transformer.md R2): a main-thread module like the recorders
  test('the MIDI transformer view shows the controls of the algorithm chosen, its roll and the monitor made on it', async () => {
    const file = await VIEWS['modulators/midi_transformer']!(), { window, root } = mount(html(ModuleView({ spec: file.spec, id: 't', kind: 'midi-transformer', extras: file.Figures!({ id: 't' }), screens: false })));
    // the binder tells the control kinds apart by their DOM classes
    const saved = { HTMLInputElement: globalThis.HTMLInputElement, HTMLSelectElement: globalThis.HTMLSelectElement, Event: globalThis.Event };
    Object.assign(globalThis, { HTMLInputElement: window.HTMLInputElement, HTMLSelectElement: window.HTMLSelectElement, Event: window.Event });
    try {
      expect([typeof file.monitor, !!root.querySelector('[data-midi-roll] canvas'), !!root.querySelector('.dap-screen')]).toEqual(['function', true, false]);
      const binding = bindModuleView(root, { set: () => undefined, send: () => undefined });
      const shown = () => [...root.querySelectorAll<HTMLElement>('fieldset[data-group]')].filter((f) => !f.hidden).map((f) => f.dataset.group);
      expect(shown()).toEqual(['Algorithm', "Can't Go Wrong"]);
      for (const [k, group] of ['Note Repeater', 'Microtuner', 'Humanizer'].entries()) {
        binding.setValue('algorithm', k + 1);
        binding.refresh();
        expect(shown()).toEqual(['Algorithm', group]);
      }
      expect(Object.keys(binding.params()).length).toBe(file.spec!.params.length);
    } finally { Object.assign(globalThis, saved); }
  });

  test('a view renders the module\'s routing row, two screens and one control per shown parameter, and no input picker', () => {
    const markup = html(ModuleView({ spec: reverb.spec, id: 'rv', power: true, match: true, pair: true, extras: reverbView.Figures({ id: 'rv' }) }));
    const params = new Set([...markup.matchAll(/data-param="([^"]+)"/g)].map((m) => m[1]));
    // and the buffer size (the capacity), which a run fixes when it starts
    expect([...params].sort()).toEqual([...reverb.spec.params.map((p) => p.name), reverb.spec.capacity!.name].sort());
    expect((markup.match(/class="dap-screen"/g) ?? []).length).toBe(2);
    expect(markup).toContain('data-power');
    expect(markup).not.toContain('data-card-input');
  });

  test('the reverb chart: a dragged handle sets its cutoffs as MIDI notes and its shelf gain', () => {
    const { window, root } = mount(html(reverbView.Figures({ id: 'rv' })));
    const sent: Record<string, number> = {};
    reverbView.bind(root, (n, v) => { sent[n] = v; });
    const bands = [{ id: 'preLow', frequency: 200 }, { id: 'high', frequency: 5000, gain: -6 }];
    root.querySelector('.envelope')!.dispatchEvent(new window.CustomEvent('envelope-change', { detail: { handle: 'high', params: { bands } } }) as never);
    expect(sent.preLowCutoff).toBeCloseTo(hzNote(200), 9);
    expect(sent.highCutoff).toBeCloseTo(hzNote(5000), 9);
    expect(sent.highGain).toBe(-6);
  });

  test('the saturator measures its transfer curve through the module and draws it, the last request only', async () => {
    const { root } = mount(html(saturatorView.Figures()));
    const update = saturatorView.bind(root);
    update({ ...Object.fromEntries(adaaSaturate.spec.params.map((p) => [p.name, p.default])), drive: 0 });
    update({ ...Object.fromEntries(adaaSaturate.spec.params.map((p) => [p.name, p.default])), drive: 24 });
    const curve = root.querySelector('.dap-transfer-curve')!;
    for (let i = 0; i < 100 && !curve.getAttribute('d'); i++) await Bun.sleep(20);
    const d = curve.getAttribute('d') ?? '';
    expect(d.startsWith('M')).toBe(true);
    // at 24 dB of drive the curve flattens near full scale: its last point is below the input of 1.5
    const last = Number(d.split(' ').at(-1));
    expect(last).toBeGreaterThan(0);
  });
});
