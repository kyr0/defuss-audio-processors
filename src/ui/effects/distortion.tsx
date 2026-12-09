/** @jsxImportSource defuss */
/** The distortion's view (moved from site/catalog.ts, site/processor-card.ts and site/demos.ts on 2026-12-09): the
 * type's transfer curve measured through the module, one panel per type with its own amount knob (shown while that
 * type is selected), and Vital's filter and mix around the module, the filter's response measured from svf_filter.
 * Why the filter's measured response: the module and its filter are two of the package's processors; the view shows
 * each as it runs. VERIFIED: tests/site/distortion-modes.test.ts; e2e/docs.ts runs each type on its card. */
import { distortion } from '../../effects/distortion.ts';
import { svfFilter } from '../../filters/svf_filter.ts';
import { all, chart, measured, onDrag, transferCurve } from '../charts.ts';
import { AROUND, FILTER_ORDERS, filterParams, MODES, moduleParams } from '../distortion-modes.ts';
import { Knob } from '../knob.tsx';
import { Raw } from '../module-view.tsx';
import type { SetParam } from '../pads.tsx';
import { transferMarkup } from '../transfer.ts';
import { dbResonance, resonanceDb } from '../units.ts';

export const processor = distortion;

const knobs = (id: string, names: readonly string[]) => AROUND.filter((p) => names.includes(p.name)).map((p) => <Knob id={id} param={p} size="sm" value={p.default} />);

export function Figures({ id }: { id: string }) {
  const [cutoff, resonance] = AROUND.map((p) => p.default);
  const start = { bands: [{ id: 'f', label: 'Cutoff', type: 'lowpass', frequency: cutoff, Q: resonanceDb(resonance!), slope: 12 }] };
  return [
    <figure class="dap-curve dap-transfer-figure">
      <Raw html={transferMarkup('Distortion transfer curve')} />
      <figcaption>Output against input from -1.5 to 1.5, full scale marked: the type's curve at its drive, measured from held levels (before the filter and the mix)</figcaption>
    </figure>,
    <div class="dap-modes">
      {MODES.map((m) => (
        <div class="dap-mode" data-mode={String(m.type)} hidden={m.type === 0 ? undefined : true}>
          <p class="dap-mode-hint"><b>{m.name}</b> · {m.hint}</p>
          <Knob id={id} param={m.amount} value={m.amount.default} />
        </div>
      ))}
    </div>,
    <div class="dap-rack dap-around">
      <fieldset class="dap-group" data-group="Filter">
        <legend>Filter</legend>
        <figure class="dap-curve" data-filter-view>
          <div class="envelope" id={`env-${id}`} data-kind="filter" data-size="sm" data-measured-response aria-label="Filter response">
            <script type="application/json" class="envelope-source">{JSON.stringify(start)}</script>
          </div>
          <figcaption>The filter's response (svf_filter), measured from a quiet impulse; drag the handle: left and right for the cutoff, up and down for the resonance; blend goes from low pass through band pass to high pass</figcaption>
        </figure>
        <div class="dap-field">
          <label class="label" for={`${id}-filterOrder`}>position</label>
          <select class="select" data-size="sm" id={`${id}-filterOrder`} data-param="filterOrder">{FILTER_ORDERS.map((o, i) => <option value={String(i)}>{o}</option>)}</select>
        </div>
        {knobs(id, ['cutoff', 'resonance', 'blend'])}
      </fieldset>
      <fieldset class="dap-group" data-group="Output"><legend>Output</legend>{knobs(id, ['mix', 'output'])}</fieldset>
    </div>,
  ];
}

export function bind(root: HTMLElement, set: SetParam) {
  const env = root.querySelector('.envelope'), view = root.querySelector('[data-filter-view]');
  onDrag(root, ({ bands = [] }) => {
    const b = bands[0];
    if (!b) return;
    set('cutoff', b.frequency);
    if (b.Q !== undefined) set('resonance', dbResonance(b.Q));
  });
  return all(
    (p) => {
      // the selected type's panel; the filter, while its position is off, still takes its settings but sits dimmed
      for (const panel of root.querySelectorAll<HTMLElement>('[data-mode]')) panel.hidden = panel.dataset.mode !== String(p.type);
      chart(env, { bands: [{ id: 'f', label: 'Cutoff', type: 'lowpass', frequency: p.cutoff, Q: resonanceDb(p.resonance!), slope: 12 }] });
      view?.toggleAttribute('data-off', p.filterOrder === 0);
    },
    measured(root, svfFilter, filterParams),
    transferCurve(root, distortion, moduleParams),
  );
}
