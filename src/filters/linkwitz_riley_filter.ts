// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Linkwitz-Riley crossover ported from Vital: stereo in; out the low band (left, right), then the high band (left,
 * right), split at `cutoff` by fourth-order filters whose sum is an allpass. A `cutoff` change starts at the next
 * 64-sample boundary and glides from there in octaves (two stages over 10 ms), the coefficients per sample. */
export const linkwitzRileyFilter = defineProcessor({
  name: 'linkwitz_riley_filter',
  wasm: new URL('../../wasm/filters/linkwitz_riley_filter.wasm', import.meta.url),
  inputs: 2,
  outputs: 4,
  params: [{ name: 'cutoff', default: 1000, min: 20, max: 20000, unit: 'Hz' }],
});
export const { spec, load, render, live } = linkwitzRileyFilter;
