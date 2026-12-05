/** Controls that set several parameters on one surface (plans/2026-12-05_22-48_card-ux.md, decision 3): the step gate's
 * steps as bars to draw, and an XY pad for the formant filter's vowel. Each widget only reads the parameters it is given
 * and reports changes through `set`; the card owns the knobs, which stay the parameters' single source.
 * VERIFIED: e2e/docs.ts toggles a step with Enter (its knob goes 0 to 1) and moves the vowel's x by 0.02 with an arrow. */

type Set = (name: string, value: number) => void;
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** The step gate's pattern: one bar per step, its height the step's level. Pointer: press and drag across bars to draw
 * levels (snapped to 0.05); keyboard: a bar is a slider (arrows by 0.1, Home and End for 0 and 1, Enter toggles). Bars
 * past the step count are dimmed. */
export function stepsMarkup(count: number): string {
  const bars = Array.from({ length: count }, (_, k) => `<span class="dap-step" role="slider" tabindex="0" aria-label="Step ${k + 1}" aria-valuemin="0" aria-valuemax="1" aria-valuenow="0" data-step="${k + 1}"><span class="dap-step-level"></span></span>`).join('');
  return `<figure class="dap-curve"><div class="dap-steps" data-steps>${bars}</div><figcaption>The pattern: draw the steps' levels, or focus a step and use the arrows; Enter turns a step on or off</figcaption></figure>`;
}

export function bindSteps(root: HTMLElement, set: Set): (params: Record<string, number>) => void {
  const grid = root.querySelector<HTMLElement>('[data-steps]')!, bars = [...grid.querySelectorAll<HTMLElement>('.dap-step')];
  const level = (bar: HTMLElement) => Number(bar.getAttribute('aria-valuenow'));
  const put = (bar: HTMLElement, v: number) => set(`step${bar.dataset.step}`, Math.round(clamp01(v) * 20) / 20);
  const at = (e: PointerEvent) => {
    const r = grid.getBoundingClientRect(), k = Math.floor(((e.clientX - r.left) / r.width) * bars.length);
    const bar = bars[Math.min(bars.length - 1, Math.max(0, k))]!, b = bar.getBoundingClientRect();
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

/** The formant filter's vowel: x and y on one square, (0, 0) at the bottom left, each corner labelled with the vowel the
 * header places there for the style (c/filters/formant_filter.h). Pointer drags the dot; arrows move it by 0.02. */
const VOWELS = [['A', 'I', 'U', 'O'], ['A', 'O', 'I', 'E']]; // style: (0,0), (1,0), (0,1), (1,1)

export function xyMarkup(label: string): string {
  const corners = ['bl', 'br', 'tl', 'tr'].map((c) => `<span class="dap-xy-corner" data-corner="${c}"></span>`).join('');
  return `<figure class="dap-curve dap-xy-figure"><div class="dap-xy" data-xy>${corners}<span class="dap-xy-dot" role="slider" tabindex="0" aria-label="${label}" aria-valuemin="0" aria-valuemax="1" aria-valuenow="0.5"></span></div><figcaption>Drag between the vowels at the corners, or focus the dot and use the arrows</figcaption></figure>`;
}

export function bindXY(root: HTMLElement, set: Set): (params: Record<string, number>) => void {
  const pad = root.querySelector<HTMLElement>('[data-xy]')!, dot = pad.querySelector<HTMLElement>('.dap-xy-dot')!;
  let x = 0.5, y = 0.5;
  const at = (e: PointerEvent) => {
    const r = pad.getBoundingClientRect();
    set('x', clamp01((e.clientX - r.left) / r.width));
    set('y', clamp01((r.bottom - e.clientY) / r.height));
  };
  pad.addEventListener('pointerdown', (e) => { pad.setPointerCapture(e.pointerId); at(e); dot.focus(); e.preventDefault(); });
  pad.addEventListener('pointermove', (e) => { if (pad.hasPointerCapture(e.pointerId)) at(e); });
  dot.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 0.005 : 0.02, move = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowDown: [0, -step], ArrowUp: [0, step] }[e.key];
    if (!move) return;
    if (move[0]) set('x', clamp01(x + move[0]));
    if (move[1]) set('y', clamp01(y + move[1]));
    e.preventDefault();
  });
  return (p) => {
    x = p.x ?? 0.5;
    y = p.y ?? 0.5;
    dot.style.left = `${x * 100}%`;
    dot.style.top = `${(1 - y) * 100}%`;
    dot.setAttribute('aria-valuetext', `x ${x.toFixed(2)}, y ${y.toFixed(2)}`);
    const vowels = VOWELS[Math.trunc(p.style ?? 0)] ?? VOWELS[0]!;
    pad.querySelectorAll<HTMLElement>('.dap-xy-corner').forEach((c, i) => { c.textContent = vowels[i]!; });
  };
}
