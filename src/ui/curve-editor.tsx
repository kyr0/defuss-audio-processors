/** @jsxImportSource defuss */
/** A curve editor (plans/01-existing-processors-20261210-bfd26955.md A2, "Editor"): a wide graph of one cycle of a
 * Curve with its points and, for a cubic segment, its handles; a toolbar (undo, redo, reverse, invert, duplicate,
 * normalize, four factory shapes, a grid); and a list of the points with their x, y, segment and bend as numbers, for
 * keyboard and touch. The edits are src/ui/curve-edit.ts's, so what the graph does is what the tests check.
 * Graph input: drag a point (Shift: a tenth of the motion; the grid snaps x unless Alt is held), drag a handle of the
 * selected cubic segment, double click empty space to add a point or a point to delete it; focused, the arrows move the
 * selected point (Shift: finer), [ and ] select the previous and next point, Delete removes it, Ctrl or Cmd with Z
 * undoes and with Shift+Z or Y redoes, with C and V copies and pastes the curve as JSON. Every completed gesture is one
 * step of the history and one `onChange`, so the module hears whole curves, not the frames of a drag.
 * A host can draw a playback cursor (`cursor`) and a dashed ghost of an input's level by phase behind the curve
 * (`ghost`); a button hides the graph, the toolbar and the list, so the module's knobs below stay in reach.
 * Why a canvas with a list beside it rather than SVG handles alone: a curve has up to 256 points and a cubic's handles,
 * which a canvas redraws cheaply while dragging, and the list gives every value to a screen reader and a keyboard.
 * VERIFIED: e2e/docs.ts moves a point of the volume shaper's curve with the keyboard and the pointer, and undoes it. */
import { checkCurve, evaluateCurve, type Curve, type CurveSegment } from '../curve.ts';
import { CurveHistory, deletePoint, duplicate, factoryShape, insertPoint, invertY, moveHandle, movePoint, normalize, reverseX, setSegment } from './curve-edit.ts';

const SEGMENTS: readonly CurveSegment[] = ['hold', 'line', 'power', 'cubic'];
const FACTORY = ['ramp', 'triangle', 'square', 'duck'] as const;
const GRIDS: readonly [string, number][] = [['off', 0], ['1/4', 1 / 4], ['1/8', 1 / 8], ['1/16', 1 / 16], ['1/32', 1 / 32]];

/** The editor's markup; `bindCurveEditor` gives it its behaviour. */
export function CurveEditor({ label }: { label: string }) {
  const action = (name: string, text: string) => <button class="btn" data-variant="outline" data-size="sm" type="button" data-curve-action={name}>{text}</button>;
  return (
    <div class="dap-curve-editor" data-curve-editor>
      <button class="btn" data-variant="ghost" data-size="sm" type="button" aria-expanded="true" data-curve-collapse>Hide the graph</button>
      <div class="dap-curve-body" data-curve-body>
      <div class="dap-curve-tools" role="toolbar" aria-label={`${label}: edits`}>
        {action('undo', 'Undo')}{action('redo', 'Redo')}{action('reverse', 'Reverse')}{action('invert', 'Invert')}
        {action('duplicate', 'Duplicate')}{action('normalize', 'Normalize')}
        <label>Shape <select class="select" data-size="sm" data-curve-factory><option value="">…</option>{FACTORY.map((f) => <option value={f}>{f}</option>)}</select></label>
        <label>Grid <select class="select" data-size="sm" data-curve-grid>{GRIDS.map(([name, step]) => <option value={String(step)} selected={name === '1/16'}>{name}</option>)}</select></label>
      </div>
      <canvas class="dap-curve-graph" tabindex="0" role="application" aria-label={`${label}: drag the points, double click to add or remove one, arrows move the selected point, [ and ] select another`} data-curve-graph></canvas>
      <table class="dap-curve-points" data-curve-points aria-label={`${label}: points`}>
        <thead><tr><th scope="col">x</th><th scope="col">y</th><th scope="col">Segment</th><th scope="col">Bend</th></tr></thead>
        <tbody></tbody>
      </table>
      </div>
    </div>
  );
}

export interface CurveEditorBinding {
  /** The curve as it is now. */
  curve(): Curve;
  /** Replaces the curve (not a step of the history, no `onChange`): a host's own load. */
  set(curve: Curve): void;
  /** Draws the playback cursor at phase `x` (null: none); the graph's data-cursor holds it. */
  cursor(x: number | null): void;
  /** Draws a ghost behind the curve, `values` in [0, 1] spread over one cycle (an input's level by phase; null: none),
   * dashed, so it never reads as the curve; the graph's data-ghost holds its length. */
  ghost(values: Float32Array | null): void;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Gives the markup of `CurveEditor` in `root` its behaviour, starting from `curve`; `onChange` hears every completed
 * edit's curve. */
export function bindCurveEditor(root: HTMLElement, curve: Curve, onChange: (curve: Curve) => void): CurveEditorBinding {
  const canvas = root.querySelector<HTMLCanvasElement>('[data-curve-graph]')!, body = root.querySelector<HTMLTableSectionElement>('[data-curve-points] tbody')!;
  const gridSelect = root.querySelector<HTMLSelectElement>('[data-curve-grid]')!;
  let history = new CurveHistory(checkCurve(curve));
  let live = history.current, selected = live.points[0]?.id ?? '';
  let cursorAt: number | null = null, ghostValues: Float32Array | null = null;
  const low = () => (live.domain === 'bipolar' ? -1 : 0);
  const grid = () => Number(gridSelect.value) || 0;
  const box = () => canvas.getBoundingClientRect();
  const toPx = (x: number, y: number) => { const r = box(); return [x * r.width, (1 - (y - low()) / (1 - low())) * r.height] as const; };
  const fromPx = (px: number, py: number) => { const r = box(); return [clamp(px / r.width, 0, 1), clamp(low() + (1 - py / r.height) * (1 - low()), low(), 1)] as const; };
  const index = () => Math.max(0, live.points.findIndex((p) => p.id === selected));
  /** Where a selected cubic segment's handles are drawn: point i's out handle and the next point's in handle. */
  const handles = () => {
    const i = index(), a = live.points[i]!, b = live.points[(i + 1) % live.points.length]!;
    if (a.segment !== 'cubic') return [];
    const x3 = i + 1 < live.points.length ? b.x : b.x + 1, third = (x3 - a.x) / 3;
    const out = a.out ?? { x: third, y: 0 }, into = b.in ?? { x: -third, y: 0 };
    return [{ id: a.id, which: 'out' as const, x: a.x + out.x, y: a.y + out.y }, { id: b.id, which: 'in' as const, x: x3 + into.x, y: b.y + into.y }];
  };

  const draw = () => {
    const r = box(), dpr = globalThis.devicePixelRatio || 1, w = Math.max(1, Math.round(r.width * dpr)), h = Math.max(1, Math.round(r.height * dpr));
    // a canvas resized clears and reallocates: only when its box changed, since the cursor redraws every frame
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    const g = canvas.getContext('2d');
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, r.width, r.height);
    const style = getComputedStyle(canvas), ink = style.color || '#888';
    g.strokeStyle = ink;
    g.globalAlpha = 0.15;
    const step = grid();
    if (step) for (let x = step; x < 1; x += step) { const [px] = toPx(x, 0); g.beginPath(); g.moveTo(px, 0); g.lineTo(px, r.height); g.stroke(); }
    g.globalAlpha = 1;
    if (ghostValues?.length) {
      const n = ghostValues.length;
      g.save();
      g.globalAlpha = 0.18;
      g.fillStyle = ink;
      g.beginPath();
      g.moveTo(0, r.height);
      for (let k = 0; k < n; k++) g.lineTo(((k + 0.5) / n) * r.width, r.height * (1 - ghostValues[k]!));
      g.lineTo(r.width, r.height);
      g.fill();
      g.globalAlpha = 0.5;
      g.setLineDash([3, 3]);
      g.lineWidth = 1;
      g.beginPath();
      for (let k = 0; k < n; k++) { const px = ((k + 0.5) / n) * r.width, py = r.height * (1 - ghostValues[k]!); if (k) g.lineTo(px, py); else g.moveTo(px, py); }
      g.stroke();
      g.restore();
    }
    g.lineWidth = 2;
    g.beginPath();
    for (let k = 0; k <= r.width; k++) { const [px, py] = toPx(k / r.width, evaluateCurve(live, Math.min(k / r.width, 1 - 1e-9))); if (k) g.lineTo(px, py); else g.moveTo(px, py); }
    g.stroke();
    for (const h of handles()) {
      const [hx, hy] = toPx(h.x - Math.floor(h.x), h.y), base = live.points.find((p) => p.id === h.id)!, [bx, by] = toPx(base.x, base.y);
      g.lineWidth = 1;
      g.beginPath(); g.moveTo(bx, by); g.lineTo(hx, hy); g.stroke();
      g.beginPath(); g.arc(hx, hy, 4, 0, 2 * Math.PI); g.stroke();
    }
    for (const p of live.points) {
      const [px, py] = toPx(p.x, p.y);
      g.beginPath(); g.arc(px, py, p.id === selected ? 7 : 5, 0, 2 * Math.PI);
      g.fillStyle = ink;
      if (p.id === selected) g.fill(); else g.stroke();
    }
    if (cursorAt !== null) {
      const [px] = toPx(cursorAt, 0);
      g.lineWidth = 1;
      g.globalAlpha = 0.8;
      g.beginPath(); g.moveTo(px, 0); g.lineTo(px, r.height); g.stroke();
      g.globalAlpha = 1;
    }
  };

  const list = () => {
    body.replaceChildren(...live.points.map((p) => {
      const row = document.createElement('tr');
      row.dataset.curvePoint = p.id;
      if (p.id === selected) row.setAttribute('aria-selected', 'true');
      const number = (name: 'x' | 'y' | 'power', value: number, min: number, max: number, step: number) => {
        const input = Object.assign(document.createElement('input'), { type: 'number', className: 'input', value: String(+value.toFixed(4)), min: String(min), max: String(max), step: String(step) });
        input.dataset.curveField = name;
        input.setAttribute('aria-label', `${name === 'power' ? 'bend' : name} of point ${p.id}`);
        input.addEventListener('focus', () => { selected = p.id; draw(); });
        input.addEventListener('change', () => {
          const v = Number(input.value);
          if (!Number.isFinite(v)) return list();
          commit(name === 'power' ? setSegment(live, p.id, 'power', { power: clamp(v, -20, 20), ...(p.smooth === undefined ? {} : { smooth: p.smooth }) }) : movePoint(live, p.id, name === 'x' ? v : p.x, name === 'y' ? v : p.y));
        });
        const cell = document.createElement('td');
        cell.append(input);
        return cell;
      };
      const seg = document.createElement('select');
      seg.className = 'select';
      seg.dataset.curveField = 'segment';
      seg.setAttribute('aria-label', `segment after point ${p.id}`);
      for (const s of SEGMENTS) seg.append(Object.assign(document.createElement('option'), { value: s, textContent: s, selected: s === p.segment }));
      seg.addEventListener('change', () => commit(setSegment(live, p.id, seg.value as CurveSegment)));
      const segCell = document.createElement('td');
      segCell.append(seg);
      row.append(number('x', p.x, 0, 1, 0.001), number('y', p.y, low(), 1, 0.001), segCell, number('power', p.power ?? 0, -20, 20, 0.1));
      return row;
    }));
  };

  const show = () => { draw(); list(); };
  /** One completed edit: a step of the history, and the host hears it. */
  const commit = (next: Curve) => {
    live = history.commit(next);
    if (!live.points.some((p) => p.id === selected)) selected = live.points[0]!.id;
    show();
    onChange(live);
  };
  // undo and redo move through the history, which already holds those curves: shown and sent, not committed again
  const travel = (to: Curve) => {
    live = to;
    if (!live.points.some((q) => q.id === selected)) selected = live.points[0]!.id;
    show();
    onChange(live);
  };
  const step = (move: () => Curve) => { try { commit(move()); } catch { /* an edit the curve refuses (the last point, a full x): nothing changes */ } };

  // pointer: drag a point or a handle; the motion is applied to the curve as it was when the drag began
  let drag: { start: Curve; kind: 'point' | 'handle'; id: string; which?: 'in' | 'out'; x0: number; y0: number; px0: number; py0: number } | null = null;
  const hit = (px: number, py: number) => {
    for (const h of handles()) { const [hx, hy] = toPx(h.x - Math.floor(h.x), h.y); if (Math.hypot(hx - px, hy - py) <= 8) return { kind: 'handle' as const, id: h.id, which: h.which }; }
    let best: { kind: 'point'; id: string } | null = null, near = 10;
    for (const p of live.points) { const [x, y] = toPx(p.x, p.y), d = Math.hypot(x - px, y - py); if (d <= near) { near = d; best = { kind: 'point', id: p.id }; } }
    return best;
  };
  canvas.addEventListener('pointerdown', (e) => {
    const r = box(), px = e.clientX - r.left, py = e.clientY - r.top, target = hit(px, py);
    if (!target) return;
    try { canvas.setPointerCapture(e.pointerId); } catch { /* a synthetic pointer */ }
    if (target.kind === 'point') selected = target.id;
    const base = live.points.find((p) => p.id === target.id)!, h = target.kind === 'handle' ? handles().find((q) => q.id === target.id && q.which === target.which)! : null;
    drag = { start: live, kind: target.kind, id: target.id, ...(target.kind === 'handle' ? { which: target.which } : {}), x0: h ? h.x - base.x : base.x, y0: h ? h.y - base.y : base.y, px0: px, py0: py };
    show();
    e.preventDefault();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const r = box(), scale = e.shiftKey ? 0.1 : 1;
    const dx = ((e.clientX - r.left - drag.px0) / r.width) * scale, dy = (-(e.clientY - r.top - drag.py0) / r.height) * (1 - low()) * scale;
    try {
      live = drag.kind === 'point'
        ? movePoint(drag.start, drag.id, drag.x0 + dx, drag.y0 + dy, e.altKey ? undefined : grid())
        : moveHandle(drag.start, drag.id, drag.which!, { x: drag.x0 + dx, y: drag.y0 + dy });
    } catch { /* held where it was */ }
    draw();
  });
  // the drag ends on the curve drawn last, which becomes one step of the history
  const release = () => {
    if (!drag) return;
    const last = live, start = drag.start;
    drag = null;
    live = start;
    if (last !== start) commit(last);
    else show();
  };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
  canvas.addEventListener('dblclick', (e) => {
    const r = box(), px = e.clientX - r.left, py = e.clientY - r.top, target = hit(px, py);
    if (target?.kind === 'point') return step(() => deletePoint(live, target.id));
    const [x, y] = fromPx(px, py);
    step(() => {
      const added = insertPoint(live, x, y, e.altKey ? undefined : grid());
      selected = added.id;
      return added.curve;
    });
  });
  canvas.addEventListener('keydown', (e) => {
    const p = live.points[index()]!, fine = e.shiftKey ? 0.1 : 1, mod = e.ctrlKey || e.metaKey;
    const nudge = (dx: number, dy: number) => step(() => movePoint(live, p.id, p.x + dx * fine, p.y + dy * fine * (1 - low())));
    const key = e.key.toLowerCase();
    if (mod && key === 'z') travel(e.shiftKey ? history.redo() : history.undo());
    else if (mod && key === 'y') travel(history.redo());
    else if (mod && key === 'c') void navigator.clipboard?.writeText(JSON.stringify(live)).catch(() => undefined);
    else if (mod && key === 'v') void navigator.clipboard?.readText().then((t) => step(() => checkCurve(JSON.parse(t) as Curve))).catch(() => undefined);
    else if (e.key === 'ArrowLeft') nudge(-(grid() || 1 / 64), 0);
    else if (e.key === 'ArrowRight') nudge(grid() || 1 / 64, 0);
    else if (e.key === 'ArrowUp') nudge(0, 0.05);
    else if (e.key === 'ArrowDown') nudge(0, -0.05);
    else if (e.key === '[' || e.key === ']') { selected = live.points[(index() + (e.key === ']' ? 1 : -1) + live.points.length) % live.points.length]!.id; show(); }
    else if (e.key === 'Delete' || e.key === 'Backspace') step(() => deletePoint(live, p.id));
    else return;
    e.preventDefault();
  });
  for (const b of root.querySelectorAll<HTMLButtonElement>('[data-curve-action]')) {
    b.addEventListener('click', () => {
      const a = b.dataset.curveAction;
      if (a === 'undo') return travel(history.undo());
      if (a === 'redo') return travel(history.redo());
      step(() => (a === 'reverse' ? reverseX(live) : a === 'invert' ? invertY(live) : a === 'duplicate' ? duplicate(live) : normalize(live)));
    });
  }
  const factory = root.querySelector<HTMLSelectElement>('[data-curve-factory]')!;
  factory.addEventListener('change', () => {
    const kind = factory.value as (typeof FACTORY)[number];
    factory.value = '';
    if (kind) step(() => factoryShape(kind, { domain: live.domain, rate: live.rate }));
  });
  gridSelect.addEventListener('change', draw);
  new ResizeObserver(draw).observe(canvas);
  show();
  const collapse = root.querySelector<HTMLButtonElement>('[data-curve-collapse]'), body2 = root.querySelector<HTMLElement>('[data-curve-body]');
  collapse?.addEventListener('click', () => {
    const open = collapse.getAttribute('aria-expanded') !== 'true';
    collapse.setAttribute('aria-expanded', String(open));
    collapse.textContent = open ? 'Hide the graph' : 'Show the graph';
    if (body2) body2.hidden = !open;
    if (open) draw();
  });
  return {
    cursor(x) {
      cursorAt = x === null || !Number.isFinite(x) ? null : x - Math.floor(x);
      if (cursorAt === null) delete canvas.dataset.cursor; else canvas.dataset.cursor = cursorAt.toFixed(4);
      if (!body2?.hidden) draw();
    },
    ghost(values) {
      ghostValues = values;
      if (values) canvas.dataset.ghost = String(values.length); else delete canvas.dataset.ghost;
      draw();
    },
    curve: () => live,
    set(c) {
      history = new CurveHistory(checkCurve(c));
      live = history.current;
      selected = live.points[0]!.id;
      show();
    },
  };
}
