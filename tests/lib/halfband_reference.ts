/** Double-precision reference of c/lib/halfband.h for the tests: Laurent de Soras' HIIR design procedure
 * (PolyphaseIir2Designer, WTFPL; https://github.com/unevens/hiir) ported from its C++ source, and the polyphase
 * up/downsamplers of Upsampler2xFpuTpl and Downsampler2xFpuTpl. */

function transition(tbw: number): [number, number] {
  let k = Math.tan(((1 - tbw * 2) * Math.PI) / 4);
  k *= k;
  const kksqrt = (1 - k * k) ** 0.25;
  const e = (0.5 * (1 - kksqrt)) / (1 + kksqrt), e4 = e ** 4;
  return [k, e * (1 + e4 * (2 + e4 * (15 + 150 * e4)))];
}

/** compute_atten_from_order_tbw, in dB. */
export function attenuation(n: number, tbw: number): number {
  const [, q] = transition(tbw);
  const a = 4 * Math.exp((2 * n + 1) * 0.5 * Math.log(q));
  return -10 * Math.log10(a / (1 + a));
}

/** compute_coefs_spec_order_tbw. */
export function design(n: number, tbw: number): number[] {
  const [k, q] = transition(tbw), order = 2 * n + 1;
  return Array.from({ length: n }, (_, index) => {
    const c = index + 1;
    let num = 0, den = 0, term: number;
    let i = 0, j = 1;
    do {
      term = q ** (i * (i + 1)) * Math.sin(((i * 2 + 1) * c * Math.PI) / order) * j;
      num += term;
      j = -j;
      i++;
    } while (Math.abs(term) > 1e-100);
    i = 1;
    j = -1;
    do {
      term = q ** (i * i) * Math.cos((i * 2 * c * Math.PI) / order) * j;
      den += term;
      j = -j;
      i++;
    } while (Math.abs(term) > 1e-100);
    const ww = (num * q ** 0.25) / (den + 0.5), wwsq = ww * ww;
    const x = Math.sqrt((1 - wwsq * k) * (1 - wwsq / k)) / (1 + wwsq);
    return (1 - x) / (1 + x);
  });
}

/** |H(e^{j 2 pi f})| at the high rate (f in cycles per high-rate sample) of H = (A0(z^2) + z^-1 A1(z^2)) / 2. */
export function magnitude(coefs: number[], f: number): number {
  const w = 2 * Math.PI * f;
  // An allpass (a + z^-2) / (1 + a z^-2) on the unit circle: phase only.
  const phase = (a: number) => Math.atan2(-Math.sin(2 * w), a + Math.cos(2 * w)) - Math.atan2(-a * Math.sin(2 * w), 1 + a * Math.cos(2 * w));
  let p0 = 0, p1 = -w;
  coefs.forEach((a, i) => (i % 2 === 0 ? (p0 += phase(a)) : (p1 += phase(a))));
  return Math.hypot(Math.cos(p0) + Math.cos(p1), Math.sin(p0) + Math.sin(p1)) / 2;
}

/** Group delay at DC in high-rate samples: 2 (1 - a)/(1 + a) per allpass of a path, 1 for A1's z^-1, averaged. */
export function groupDelayDc(coefs: number[]): number {
  let d0 = 0, d1 = 1;
  coefs.forEach((a, i) => (i % 2 === 0 ? (d0 += (2 * (1 - a)) / (1 + a)) : (d1 += (2 * (1 - a)) / (1 + a))));
  return (d0 + d1) / 2;
}

export class Halfband {
  private x: number[];
  private y: number[];
  constructor(private coefs: number[]) {
    this.x = coefs.map(() => 0);
    this.y = coefs.map(() => 0);
  }
  private paths(s: [number, number]): [number, number] {
    this.coefs.forEach((a, i) => {
      const p = i % 2, t = (s[p]! - this.y[i]!) * a + this.x[i]!;
      this.x[i] = s[p]!;
      this.y[i] = s[p] = t;
    });
    return s;
  }
  up(v: number): [number, number] {
    return this.paths([v, v]);
  }
  down(first: number, second: number): number {
    const [s0, s1] = this.paths([second, first]);
    return 0.5 * (s0 + s1);
  }
}

/** The stages of dap_oversampler: passband to 0.45 of the base rate, 9, 5 and 4 coefficients. */
export const STAGES: [number, number][] = [[9, 0.025], [5, 0.1375], [4, 0.19375]];

export class Oversampler {
  private ups: Halfband[];
  private downs: Halfband[];
  constructor(public stages: number, round = (c: number) => c) {
    const coefs = STAGES.slice(0, stages).map(([n, t]) => design(n, t).map(round));
    this.ups = coefs.map((c) => new Halfband(c));
    this.downs = coefs.map((c) => new Halfband(c));
  }
  up(v: number): number[] {
    let out = [v];
    for (const h of this.ups) out = out.flatMap((s) => h.up(s));
    return out;
  }
  down(v: number[]): number {
    let out = v;
    for (let s = this.stages - 1; s >= 0; s--)
      out = Array.from({ length: out.length / 2 }, (_, i) => this.downs[s]!.down(out[2 * i]!, out[2 * i + 1]!));
    return out[0]!;
  }
}
