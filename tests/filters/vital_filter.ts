/** What the tests of the Vital filter ports (svf, ladder, sallen_key, dirty, diode, phaser and formant filters) share
 * about the parts c/lib/vital_filter.h puts in front of their cores: Vital's recordings run at oversampling 1x and feed
 * the cores controls that step per call, so a recorded case runs at 1x, and a case that moves a control the shipped
 * module glides runs through a test build compiled with DAP_TEST_UNSMOOTHED_CUTOFF and DAP_TEST_UNSMOOTHED_CONTROLS,
 * which steps the cutoff (and the formant filter's x, y and transpose) and hands every other change to Vital's per-call
 * glide alone, as the recording does. */
import type { Processor } from '../../src/processor.ts';
import { create } from '../../src/analysis/fft.ts';
import { compileWasm } from '../cc.ts';
import type { Fixture } from '../vital.ts';

/** A recorded case at oversampling 1x, the rate Vital recorded it at. */
export const at1x = (f: Fixture): Fixture => ({ ...f, json: { ...f.json, params: { ...f.json.params, oversampling: 0 } } });

/** Events of a recorded case that the shipped module does not glide: a reset, and the choices, which apply at the next
 * boundary as in Vital. */
const STEPPED = new Set(['reset', 'style', 'clean', 'oversampling']);

/** Whether a recorded case moves a control after its start that the shipped module glides. */
export const glides = (f: Fixture) => f.json.events.some((e) => !STEPPED.has(e.param));

/** A test build of wasm/filters/<name>.c that exports its coefficient table (DAP_TEST_TABLE) and drives its core as
 * Vital's oracle does: the cutoff steps (DAP_TEST_UNSMOOTHED_CUTOFF) and resonance, drive, blend and gain take Vital's
 * per-call glide alone (DAP_TEST_UNSMOOTHED_CONTROLS). */
export function coreBuild(name: string) {
  const build = compileWasm(`wasm/filters/${name}.c`, ['-msimd128', '-fno-slp-vectorize', '-DNDEBUG', '-DDAP_TEST_TABLE',
    '-DDAP_TEST_UNSMOOTHED_CUTOFF', '-DDAP_TEST_UNSMOOTHED_CONTROLS']);
  return { ...build, module: async () => new WebAssembly.Module(await Bun.file(build.wasm).arrayBuffer()) };
}

const N = 65_536, SR = 48_000;
let fft: Awaited<ReturnType<typeof create>> | undefined;

/** The aliasing figure of plans/2026-12-06_17-57_sound-controls-speed.md: a sine at 0.5 at the bin nearest `hz`
 * (5000.2 and 999.8 Hz give 5000.10 and 999.76), the last 65,536 of 73,728 output samples through a 4-term
 * Blackman-Harris window, and the power outside 8 bins around every harmonic below Nyquist over the power within 8 bins
 * of the fundamental, in dB. */
export async function aliasing(p: Processor, hz: number, params: Record<string, number>): Promise<number> {
  const bin = SR / N, f0 = Math.round(hz / bin) * bin, settle = 8192;
  const x = Float32Array.from({ length: settle + N }, (_, i) => 0.5 * Math.sin((2 * Math.PI * f0 * i) / SR));
  const [y] = await p.render({ sampleRate: SR, input: [x], params });
  fft ??= await create(N);
  const a = [0.35875, 0.48829, 0.14128, 0.01168];
  for (let i = 0; i < N; i++) {
    const t = (2 * Math.PI * i) / (N - 1);
    fft.time[i] = y![settle + i]! * (a[0]! - a[1]! * Math.cos(t) + a[2]! * Math.cos(2 * t) - a[3]! * Math.cos(3 * t));
  }
  const X = fft.forward();
  const power = (k: number) => (k === 0 ? X[0]! ** 2 : k === N / 2 ? X[1]! ** 2 : X[2 * k]! ** 2 + X[2 * k + 1]! ** 2);
  const mark = new Uint8Array(N / 2 + 1);
  for (let h = 1; h * f0 < SR / 2; h++) {
    const c = Math.round((h * f0) / bin);
    for (let k = Math.max(0, c - 8); k <= Math.min(N / 2, c + 8); k++) mark[k] = h === 1 ? 2 : 1;
  }
  let fundamental = 0, rest = 0;
  for (let k = 0; k <= N / 2; k++)
    if (mark[k] === 2) fundamental += power(k);
    else if (!mark[k]) rest += power(k);
  return 10 * Math.log10(rest / fundamental);
}
