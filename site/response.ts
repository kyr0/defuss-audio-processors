/** A module's own magnitude response, drawn into an envelope view (defuss-shadcn) where the view's curve, the
 * browser's biquads, differs from the module (plans/2026-12-05_22-48_card-ux.md, decision 2). The response is
 * measured: an impulse rendered through the module offline, transformed at the view's frequencies. The view keeps
 * its handles as the editor; `data-measured` hides its own curves and this path takes their place.
 * VERIFIED: tests/site/response.test.ts measures trapezoidal_svf's bell, whose design is the cookbook's, within
 * 0.01 dB of the cookbook formula. */
import type { Processor } from 'defuss-audio-processors';

/** The view's frequencies: the envelope component's 256 log-spaced points from 20 Hz to 20 kHz. */
export const FREQUENCIES = Float64Array.from({ length: 256 }, (_, i) => 20 * 1000 ** (i / 255));
/** Samples of impulse response: 0.34 s at 48 kHz, longer than a 20 Hz cut rings at the slopes the cards offer. */
const LENGTH = 16384;
/** The impulse's height: low enough that a module with drive stays in its linear range. */
const HEIGHT = 0.1;
/** Silence before the impulse, in seconds: Vital's ports drop or fade in their first 64 samples and glide from their
 * defaults to the set values through smoothers (the equalizer's 5 Hz one settles within 0.01 semitone in about
 * 0.3 s), so an impulse at the start measures neither the settings nor the steady filter. */
const WARM = 0.5;

/** The magnitude in dB of `x` at each frequency: a direct DFT at those frequencies only. */
export function magnitudeDb(x: Float32Array, rate: number, frequencies: ArrayLike<number> = FREQUENCIES): Float64Array {
  const out = new Float64Array(frequencies.length);
  for (let k = 0; k < frequencies.length; k++) {
    const w = (2 * Math.PI * frequencies[k]!) / rate, c = Math.cos(w), s = Math.sin(w);
    // the phasor e^(-i w n) by rotation, renormalized every 1024 samples against drift
    let re = 0, im = 0, pr = 1, pi = 0;
    for (let n = 0; n < x.length; n++) {
      re += x[n]! * pr;
      im += x[n]! * pi;
      const nr = pr * c + pi * s;
      pi = pi * c - pr * s;
      pr = nr;
      if ((n & 1023) === 1023) { const m = Math.hypot(pr, pi); pr /= m; pi /= m; }
    }
    out[k] = 10 * Math.log10(Math.max(1e-24, re * re + im * im));
  }
  return out;
}

/** The module's response at `params`, in dB at FREQUENCIES. */
export async function measure(processor: Processor, params: Record<string, number>, rate: number): Promise<Float64Array> {
  const at = Math.round(WARM * rate), impulse = new Float32Array(at + LENGTH);
  impulse[at] = HEIGHT;
  const [y] = await processor.render({ sampleRate: rate, input: [impulse], params });
  const db = magnitudeDb(y!.subarray(at, at + LENGTH), rate);
  const offset = 20 * Math.log10(HEIGHT);
  return db.map((v) => v - offset);
}

/** Draws `db` (at FREQUENCIES) into the view's plot, which spans 20 Hz to 20 kHz on a log axis and plus or minus
 * the view's data-range dB (24 by default) in a 1000 by 1000 box (the component's own coordinates). */
export function draw(view: HTMLElement, db: ArrayLike<number>): void {
  const svg = view.querySelector('.envelope-svg');
  if (!svg) return;
  const range = Math.abs(Number(view.getAttribute('data-range') ?? 24)) || 24;
  // as the component draws a filter: clamped to 1.2 times the range, so a curve past it leaves the box visibly
  const y = (v: number) => (1 - (Math.max(-1.2 * range, Math.min(1.2 * range, v)) + range) / (2 * range)) * 1000;
  let d = '';
  for (let i = 0; i < FREQUENCIES.length; i++) d += `${i ? 'L' : 'M'}${((i / 255) * 1000).toFixed(1)} ${y(db[i]!).toFixed(1)}`;
  setPath(view, svg, d);
}

/** Draws a static level curve, output dB for input dB, into a `dynamics` view in its own coordinates: both axes from
 * minus the view's data-range (60 by default) to 0 dB, the curve clamped just outside the box as the component does. */
export function drawLevels(view: HTMLElement, curve: (inDb: number) => number): void {
  const svg = view.querySelector('.envelope-svg');
  if (!svg) return;
  const range = Math.abs(Number(view.getAttribute('data-range') ?? 60)) || 60, f = (v: number) => (v + range) / range;
  let d = '';
  for (let i = 0; i <= 160; i++) {
    const x = -range + (range * i) / 160, fy = Math.max(-0.05, Math.min(1.05, f(curve(x))));
    d += `${i ? 'L' : 'M'}${(f(x) * 1000).toFixed(1)} ${((1 - fy) * 1000).toFixed(1)}`;
  }
  setPath(view, svg, d);
}

/** Sets the view's measured path, creating it once, and marks the view so its own curves hide. */
function setPath(view: HTMLElement, svg: Element, d: string): void {
  let path = svg.querySelector<SVGPathElement>('.dap-response');
  if (!path) {
    path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('class', 'dap-response');
    path.setAttribute('vector-effect', 'non-scaling-stroke');
    svg.appendChild(path);
  }
  path.setAttribute('d', d);
  view.setAttribute('data-measured', '');
}
