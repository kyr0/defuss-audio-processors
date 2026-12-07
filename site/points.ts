/** parameter_producer's envelope editor (requested 2026-12-07: "the parametric_envelope itself produces the values
 * based on a defined curve over time"): one loop of the curve on a canvas, its points dragged for time and value, the
 * handle in the middle of a segment dragged up or down for its curve, a double click adding or removing a point. The
 * points live in hidden inputs named for the module's parameters (point1Time to point16Curve, points), so the card reads
 * and sends them like any control.
 * Why a canvas editor in the site rather than defuss-shadcn's envelope: that component has only fixed stages (adsr,
 * dynamics, filter), and this curve has up to 16 free points.
 * The model below is c/producers/parameter_producer.h's envelope in double, so the editor draws what plays. VERIFIED:
 * tests/site/points.test.ts compares it with the module's render over a loop for several point sets. */

export interface Point {
  time: number;
  value: number;
  curve: number;
}

export const MAX_POINTS = 16;
/** Point times snap to a 1/16 beat unless Alt is held. */
const SNAP = 1 / 16;

/** The segment shape of the header (and the interpolator's): (1 - e^(-k u)) / (1 - e^(-k)), k = 8 curve, straight
 * below |k| 1e-4. */
export function shape(u: number, curve: number): number {
  const k = 8 * curve;
  return Math.abs(k) < 1e-4 ? u : (1 - Math.exp(-k * u)) / (1 - Math.exp(-k));
}

/** Where the points sit: in order, each at least at its predecessor's time, all within the loop. */
export function placed(points: readonly Point[], loop: number): number[] {
  const e: number[] = [];
  for (const [i, p] of points.entries()) e.push(Math.min(i ? Math.max(p.time, e[i - 1]!) : p.time, loop));
  return e;
}

/** The envelope's value, 0 to 1, at phase `x` beats of a loop of `loop` beats. */
export function envelopeAt(points: readonly Point[], loop: number, x: number): number {
  const n = points.length;
  if (n === 1) return points[0]!.value;
  const e = placed(points, loop);
  x -= loop * Math.floor(x / loop);
  let i = n - 1;
  if (x >= e[0]!) while (e[i]! > x) i--;
  else x += loop; // before the first point: the last segment, which wraps to it
  const ta = e[i]!, tb = i === n - 1 ? loop + e[0]! : e[i + 1]!, a = points[i]!, b = points[i === n - 1 ? 0 : i + 1]!;
  return tb > ta ? a.value + (b.value - a.value) * shape((x - ta) / (tb - ta), a.curve) : b.value;
}

/** The range's values (arp.h): from `from` toward `to` in steps of `step`, never past `to`. */
export function rangeValues(from: number, to: number, step: number): number[] {
  const n = Math.floor(Math.abs(to - from) / step + 0.001) + 1, dir = to < from ? -1 : 1;
  return Array.from({ length: n }, (_, i) => from + dir * i * step);
}

/** An envelope value mapped onto the range, snapped to its nearest value while `quantize` is on. */
export function mapped(y: number, from: number, to: number, step: number, quantize: boolean): number {
  if (!quantize) return from + (to - from) * y;
  const n = Math.floor(Math.abs(to - from) / step + 0.001) + 1, i = Math.min(Math.floor((Math.abs(to - from) * y) / step + 0.5), n - 1);
  return from + (to < from ? -1 : 1) * i * step;
}

/** The editor's markup: the canvas, then one hidden input per point parameter with the spec's defaults. */
export function pointsMarkup(defaults: Readonly<Record<string, number>>): string {
  const names = ['points', ...Array.from({ length: MAX_POINTS }, (_, k) => [`point${k + 1}Time`, `point${k + 1}Value`, `point${k + 1}Curve`]).flat()];
  const inputs = names.map((n) => `<input type="hidden" data-param="${n}" value="${defaults[n] ?? 0}" />`).join('');
  return `<figure class="dap-curve" data-when="modulationType=1"><canvas class="dap-shape dap-points" data-points tabindex="0" aria-label="Envelope points: drag a point for its time and value, a segment's middle handle up or down for its curve; double click to add or remove a point; arrow keys move the selected point, Delete removes it"></canvas>${inputs}<figcaption>One loop of the envelope over the range: drag a point for its time (snapped to 1/16 beat, Alt for free) and value, a segment's middle handle for its curve; double click adds or removes a point. The steps show what plays while quantize is on</figcaption></figure>`;
}

const css = (el: Element, name: string, fallback: string) => getComputedStyle(el).getPropertyValue(name).trim() || fallback;

/** Binds the editor in `el`: returns the redraw the card calls with its parameters after every change. Edits write
 * the hidden inputs and fire their input events, which send them to the module. */
export function bindPoints(el: HTMLElement): (params: Record<string, number>) => void {
  const canvas = el.querySelector<HTMLCanvasElement>('canvas[data-points]')!;
  const input = (name: string) => el.querySelector<HTMLInputElement>(`input[type="hidden"][data-param="${name}"]`)!;
  let p: Record<string, number> = {}, selected = 0;
  const read = (): Point[] => Array.from({ length: Math.max(1, Math.min(MAX_POINTS, Math.round(Number(input('points').value)))) }, (_, k) => ({
    time: Number(input(`point${k + 1}Time`).value), value: Number(input(`point${k + 1}Value`).value), curve: Number(input(`point${k + 1}Curve`).value),
  }));
  const write = (name: string, v: number) => {
    const i = input(name);
    if (Number(i.value) === v) return;
    i.value = String(v);
    i.dispatchEvent(new Event('input'));
  };
  const writeAll = (points: readonly Point[]) => {
    points.forEach((q, k) => { write(`point${k + 1}Time`, q.time); write(`point${k + 1}Value`, q.value); write(`point${k + 1}Curve`, q.curve); });
    write('points', points.length);
  };
  const loop = () => p.loop ?? 4;
  // the plot area in CSS pixels, with room for the axis labels
  const box = () => { const w = canvas.clientWidth, h = canvas.clientHeight; return { x0: 34, x1: w - 8, y0: 8, y1: h - 16 }; };
  const toPx = (t: number, y: number) => { const b = box(); return [b.x0 + (t / loop()) * (b.x1 - b.x0), b.y1 - y * (b.y1 - b.y0)] as const; };
  const fromPx = (x: number, y: number) => { const b = box(); return [((x - b.x0) / (b.x1 - b.x0)) * loop(), (b.y1 - y) / (b.y1 - b.y0)] as const; };
  /** Each segment's handle: the curve at its middle in time. */
  const handles = (points: readonly Point[]) => {
    const e = placed(points, loop()), n = points.length;
    return n < 2 ? [] : points.map((_, i) => {
      const ta = e[i]!, tb = i === n - 1 ? loop() + e[0]! : e[i + 1]!, t = (ta + tb) / 2;
      return { i, t: t % loop(), y: envelopeAt(points, loop(), t), length: tb - ta };
    }).filter((h) => h.length > 0);
  };

  const draw = () => {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) { requestAnimationFrame(draw); return; } // hidden until the mode shows it
    const dpr = devicePixelRatio || 1;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const g = canvas.getContext('2d')!, b = box(), points = read(), e = placed(points, loop());
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const fg = css(canvas, '--muted-foreground', '#888'), accent = css(canvas, '--primary', '#22d3ee'), magenta = css(canvas, '--dap-magenta', '#ec4899');
    g.font = '10px ui-monospace, monospace';
    g.fillStyle = fg;
    g.strokeStyle = `color-mix(in oklch, ${fg} 25%, transparent)`;
    g.lineWidth = 1;
    // beat lines, labelled, at most about 16
    const every = Math.max(1, 2 ** Math.ceil(Math.log2(loop() / 16)));
    for (let t = 0; t <= loop() + 1e-9; t += every) {
      const [x] = toPx(t, 0);
      g.beginPath(); g.moveTo(x, b.y0); g.lineTo(x, b.y1); g.stroke();
      g.fillText(String(+t.toFixed(2)), x - 3, h - 4);
    }
    // the range's values as faint lines (thinned when dense), the range's ends labelled
    const from = p.from ?? 0, to = p.to ?? 1, step = p.step ?? 1, values = rangeValues(from, to, step);
    const span = Math.abs(to - from) || 1, thin = Math.max(1, Math.ceil(values.length / 24));
    values.forEach((v, i) => {
      if (i % thin) return;
      const [, y] = toPx(0, Math.abs(v - from) / span);
      g.beginPath(); g.moveTo(b.x0, y); g.lineTo(b.x1, y); g.stroke();
    });
    g.fillText(String(+from.toFixed(3)), 2, b.y1 + 3);
    g.fillText(String(+to.toFixed(3)), 2, b.y0 + 7);
    // what plays with quantize on: the steps, in magenta
    if (p.quantize !== 0) {
      g.strokeStyle = magenta;
      g.globalAlpha = 0.7;
      g.beginPath();
      for (let x = b.x0; x <= b.x1; x++) {
        const [t] = fromPx(x, 0), v = mapped(envelopeAt(points, loop(), t), from, to, step, true), [, y] = toPx(0, Math.abs(v - from) / span);
        if (x === b.x0) g.moveTo(x, y); else g.lineTo(x, y);
      }
      g.stroke();
      g.globalAlpha = 1;
    }
    // the curve
    g.strokeStyle = accent;
    g.lineWidth = 2;
    g.beginPath();
    for (let x = b.x0; x <= b.x1; x++) {
      const [t] = fromPx(x, 0), [, y] = toPx(0, envelopeAt(points, loop(), t));
      if (x === b.x0) g.moveTo(x, y); else g.lineTo(x, y);
    }
    g.stroke();
    // the segment handles, then the points, the selected one filled
    for (const hd of handles(points)) {
      const [x, y] = toPx(hd.t, hd.y);
      g.fillStyle = accent;
      g.fillRect(x - 3, y - 3, 6, 6);
    }
    points.forEach((q, i) => {
      const [x, y] = toPx(e[i]!, q.value);
      g.beginPath(); g.arc(x, y, 5, 0, 2 * Math.PI);
      g.fillStyle = i === selected ? accent : css(canvas, '--background', '#000');
      g.fill();
      g.strokeStyle = accent;
      g.lineWidth = 2;
      g.stroke();
    });
  };

  const at = (ev: MouseEvent) => { const r = canvas.getBoundingClientRect(); return [ev.clientX - r.left, ev.clientY - r.top] as const; };
  const hit = (x: number, y: number) => {
    const points = read(), e = placed(points, loop());
    for (let i = points.length - 1; i >= 0; i--) { const [px, py] = toPx(e[i]!, points[i]!.value); if (Math.hypot(px - x, py - y) <= 8) return { point: i }; }
    for (const hd of handles(points)) { const [px, py] = toPx(hd.t, hd.y); if (Math.hypot(px - x, py - y) <= 8) return { segment: hd.i }; }
    return null;
  };
  /** Moves point `i` to (t, y): within its neighbours' times, so the points stay in order, and the loop. */
  const move = (points: Point[], i: number, t: number, y: number, free: boolean) => {
    const e = placed(points, loop()), lo = i ? e[i - 1]! : 0, hi = i < points.length - 1 ? e[i + 1]! : loop();
    const snapped = free ? t : Math.round(t / SNAP) * SNAP;
    points[i] = { ...points[i]!, time: Math.min(hi, Math.max(lo, snapped)), value: Math.min(1, Math.max(0, y)) };
  };

  canvas.addEventListener('pointerdown', (ev) => {
    const [x, y] = at(ev), target = hit(x, y);
    if (!target) return;
    ev.preventDefault();
    try { canvas.setPointerCapture(ev.pointerId); } catch { /* a synthetic pointer */ }
    const startY = y, points = read(), start = 'segment' in target ? points[target.segment!]!.curve : 0;
    if ('point' in target) selected = target.point!;
    const drag = (m: PointerEvent) => {
      const [mx, my] = at(m), now = read();
      if ('point' in target) {
        const [t, v] = fromPx(mx, my);
        move(now, target.point!, t, v, m.altKey);
      } else {
        // up raises the segment's middle: a rising segment's curve grows, a falling one's shrinks
        const i = target.segment!, b = now[i === now.length - 1 ? 0 : i + 1]!, dir = b.value < now[i]!.value ? -1 : 1;
        now[i] = { ...now[i]!, curve: Math.min(1, Math.max(-1, start + (dir * (startY - my)) / 80)) };
      }
      writeAll(now);
      draw();
    };
    const end = () => { canvas.removeEventListener('pointermove', drag); canvas.removeEventListener('pointerup', end); canvas.removeEventListener('pointercancel', end); };
    canvas.addEventListener('pointermove', drag);
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
    draw();
  });
  canvas.addEventListener('dblclick', (ev) => {
    const [x, y] = at(ev), target = hit(x, y), points = read();
    if (target && 'point' in target) {
      if (points.length === 1) return;
      points.splice(target.point!, 1);
      selected = Math.min(selected, points.length - 1);
    } else if (points.length < MAX_POINTS) {
      const [t, v] = fromPx(x, y), e = placed(points, loop());
      const time = Math.min(loop(), Math.max(0, ev.altKey ? t : Math.round(t / SNAP) * SNAP));
      const k = e.findIndex((ei) => ei > time);
      selected = k < 0 ? points.length : k;
      points.splice(selected, 0, { time, value: Math.min(1, Math.max(0, v)), curve: 0 });
    } else return;
    writeAll(points);
    draw();
  });
  canvas.addEventListener('keydown', (ev) => {
    const points = read();
    if (selected >= points.length) selected = points.length - 1;
    const q = points[selected]!, e = placed(points, loop());
    const step: Record<string, [number, number]> = { ArrowLeft: [-SNAP, 0], ArrowRight: [SNAP, 0], ArrowUp: [0, 0.05], ArrowDown: [0, -0.05] };
    if (step[ev.key]) {
      move(points, selected, e[selected]! + step[ev.key]![0], q.value + step[ev.key]![1], true);
    } else if ((ev.key === 'Delete' || ev.key === 'Backspace') && points.length > 1) {
      points.splice(selected, 1);
      selected = Math.min(selected, points.length - 1);
    } else if (ev.key === 'Enter' || ev.key === ' ') {
      // the next point becomes the selected one
      selected = (selected + 1) % points.length;
      ev.preventDefault();
      draw();
      return;
    } else return;
    ev.preventDefault();
    writeAll(points);
    draw();
  });
  return (params) => { p = params; draw(); };
}
