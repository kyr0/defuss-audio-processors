// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Frequency shifter: inputs left and right; out every frequency moved by `shift` Hz (up for positive, down for
 * negative), single sideband through O. Niemitalo's 90 degree allpass pair, or both sidebands in `mode` ring. The
 * right channel shifts by shift x (1 - 2 `spread`), so spread 1 mirrors it. `feedback` sends the output back into the
 * shifter for rising or falling barber-pole sweeps; `mix` 0 passes the input bit for bit. `shift`, `spread`, `mix`
 * and `feedback` glide to a new value over about 10 ms. No latency. */
export const frequencyShifter = defineProcessor({
  name: 'frequency_shifter',
  wasm: new URL('../../wasm/effects/frequency_shifter.wasm', import.meta.url),
  inputs: 2,
  outputs: 2,
  params: [
    { name: 'shift', default: 0, min: -2000, max: 2000, unit: 'Hz' },
    { name: 'mode', default: 0, min: 0, max: 1, values: ['shift', 'ring'] },
    { name: 'mix', default: 1, min: 0, max: 1 },
    { name: 'feedback', default: 0, min: 0, max: 0.95 },
    { name: 'spread', default: 0, min: 0, max: 1 },
  ],
});
export const { spec, load, render, live } = frequencyShifter;
