/** @jsxImportSource defuss */
/** Controls that set several parameters on one surface (plans/2026-12-05_22-48_card-ux.md, decision 3; reusable
 * components since 2026-12-08, plans/2026-12-08_21-49_hero-rig-workflow.md P1, the XY pad on request): a step grid of
 * bars to draw, and an XY pad that sets two parameters at once. Each is markup plus a binder: the binder only reads the
 * parameters it is given and reports changes through `set`, so the host's controls stay the parameters' single source.
 * VERIFIED: e2e/docs.ts toggles a step with Enter (its knob goes 0 to 1) and moves the vowel's x by 0.02 with an arrow;
 * tests/ui/pads.test.ts renders both on the server. */

/** What a binder reports: a parameter and its new value. */
export type SetParam = (name: string, value: number) => void;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** The step grid: one bar per step, its height the step's level. */
export function Steps({ count, caption = 'The pattern: draw the steps\' levels, or focus a step and use the arrows; Enter turns a step on or off' }: { count: number; caption?: string }) {
  return (
    <figure class="dap-curve">
      <div class="dap-steps" data-steps>
        {Array.from({ length: count }, (_, k) => (
          <span class="dap-step" role="slider" tabindex="0" aria-label={`Step ${k + 1}`} aria-valuemin="0" aria-valuemax="1" aria-valuenow="0" data-step={k + 1}><span class="dap-step-level"></span></span>
        ))}
      </div>
      <figcaption>{caption}</figcaption>
    </figure>
  );
}

/** Binds a step grid: press and drag across bars to draw levels (snapped to 0.05); a focused bar is a slider (arrows by
 * 0.1, Home and End for 0 and 1, Enter toggles). Bars past `steps` are dimmed. Parameters `step1`, `step2`, ... */
export function bindSteps(root: HTMLElement, set: SetParam): (params: Record<string, number>) => void {
  const grid = root.querySelector<HTMLElement>('[data-steps]')!, bars = [...grid.querySelectorAll<HTMLElement>('.dap-step')];
  const level = (bar: HTMLElement) => Number(bar.getAttribute('aria-valuenow'));
  const put = (bar: HTMLElement, v: number) => set(`step${bar.dataset.step}`, Math.round(clamp(v, 0, 1) * 20) / 20);
  const at = (e: PointerEvent) => {
    const r = grid.getBoundingClientRect(), k = Math.floor(((e.clientX - r.left) / r.width) * bars.length);
    const bar = bars[clamp(k, 0, bars.length - 1)]!, b = bar.getBoundingClientRect();
    put(bar, (b.bottom - e.clientY) / b.height);
  };
  grid.addEventListener('pointerdown', (e) => { grid.setPointerCapture(e.pointerId); at(e); e.preventDefault(); });
  grid.addEventListener('pointermove', (e) => { if (grid.hasPointerCapture(e.pointerId)) at(e); });
  for (const bar of bars)
    bar.addEventListener('keydown', (e) => {
      const v = level(bar), next = { ArrowUp: v + 0.1, ArrowRight: v + 0.1, ArrowDown: v - 0.1, ArrowLeft: v - 0.1, Home: 0, End: 1, Enter: v > 0 ? 0 : 1 }[e.key];
      if (next === undefined) return;
      put(bar, next);
      e.preventDefault();
    });
  return (p) => {
    for (const bar of bars) {
      const k = Number(bar.dataset.step), v = p[`step${k}`] ?? 0;
      bar.setAttribute('aria-valuenow', String(v));
      bar.style.setProperty('--level', String(v));
      bar.toggleAttribute('data-off', k > (p.steps ?? bars.length));
    }
  };
}

export interface XYPadProps {
  /** The dot's accessible name. */
  label: string;
  caption?: string;
  /** Labels at the corners: bottom left, bottom right, top left, top right (the binder can change them). */
  corners?: readonly [string, string, string, string];
}

const CORNERS = ['bl', 'br', 'tl', 'tr'] as const;

/** An XY pad: a square with a dot, (min, min) at the bottom left. */
export function XYPad({ label, caption = 'Drag between the corners, or focus the dot and use the arrows', corners }: XYPadProps) {
  return (
    <figure class="dap-curve dap-xy-figure">
      <div class="dap-xy" data-xy>
        {CORNERS.map((c, i) => <span class="dap-xy-corner" data-corner={c}>{corners?.[i] ?? ''}</span>)}
        <span class="dap-xy-dot" role="slider" tabindex="0" aria-label={label} aria-valuemin="0" aria-valuemax="1" aria-valuenow="0.5"></span>
      </div>
      <figcaption>{caption}</figcaption>
    </figure>
  );
}

export interface XYPadOptions {
  /** The parameters on the axes (default "x" and "y"). */
  x?: string;
  y?: string;
  /** Each axis' range (default 0 to 1); the pad spans it linearly. */
  xRange?: readonly [number, number];
  yRange?: readonly [number, number];
  /** Corner labels from the parameters (bottom left, bottom right, top left, top right), when they depend on them. */
  corners?: (params: Readonly<Record<string, number>>) => readonly string[] | undefined;
  /** The arrow keys' step as a share of the range, and with Shift (default 0.02 and 0.005). */
  step?: number;
  fine?: number;
}

/** Binds the XY pad in `root`: a drag sets both parameters, the arrows move the focused dot. Returns the update that
 * places the dot (and the corner labels) from the parameters. */
export function bindXYPad(root: HTMLElement, set: SetParam, options: XYPadOptions = {}): (params: Record<string, number>) => void {
  const { x = 'x', y = 'y', xRange = [0, 1], yRange = [0, 1], corners, step = 0.02, fine = 0.005 } = options;
  const pad = root.querySelector<HTMLElement>('[data-xy]')!, dot = pad.querySelector<HTMLElement>('.dap-xy-dot')!;
  const value = (u: number, [lo, hi]: readonly [number, number]) => lo + clamp(u, 0, 1) * (hi - lo);
  const share = (v: number, [lo, hi]: readonly [number, number]) => (hi === lo ? 0 : (v - lo) / (hi - lo));
  let u = 0.5, w = 0.5;
  const at = (e: PointerEvent) => {
    const r = pad.getBoundingClientRect();
    set(x, value((e.clientX - r.left) / r.width, xRange));
    set(y, value((r.bottom - e.clientY) / r.height, yRange));
  };
  pad.addEventListener('pointerdown', (e) => { pad.setPointerCapture(e.pointerId); at(e); dot.focus(); e.preventDefault(); });
  pad.addEventListener('pointermove', (e) => { if (pad.hasPointerCapture(e.pointerId)) at(e); });
  dot.addEventListener('keydown', (e) => {
    const d = e.shiftKey ? fine : step, move = { ArrowLeft: [-d, 0], ArrowRight: [d, 0], ArrowDown: [0, -d], ArrowUp: [0, d] }[e.key];
    if (!move) return;
    if (move[0]) set(x, value(u + move[0], xRange));
    if (move[1]) set(y, value(w + move[1], yRange));
    e.preventDefault();
  });
  return (p) => {
    u = clamp(share(p[x] ?? value(0.5, xRange), xRange), 0, 1);
    w = clamp(share(p[y] ?? value(0.5, yRange), yRange), 0, 1);
    dot.style.left = `${u * 100}%`;
    dot.style.top = `${(1 - w) * 100}%`;
    dot.setAttribute('aria-valuetext', `${x} ${(p[x] ?? 0).toFixed(2)}, ${y} ${(p[y] ?? 0).toFixed(2)}`);
    const labels = corners?.(p);
    if (labels) pad.querySelectorAll<HTMLElement>('.dap-xy-corner').forEach((c, i) => { c.textContent = labels[i] ?? ''; });
  };
}
