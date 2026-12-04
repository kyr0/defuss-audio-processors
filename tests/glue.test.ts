import { expect, test } from 'bun:test';
import { adaaSaturate } from '../src/effects/adaa_saturate.ts';
import { trapezoidalSvf } from '../src/filters/trapezoidal_svf.ts';
import { compileWasm } from './cc.ts';
import { noise, same, SR } from './dsp.ts';


test('glue code that fuses two cores per sample equals the two processors in a row', async () => {
  const { wasm, stderr } = compileWasm('tests/glue/strip.c');
  expect(stderr).toBe('');
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(await Bun.file(wasm).arrayBuffer()), {}) as unknown as {
    exports: { memory: WebAssembly.Memory; setup(sr: number, cutoff: number, drive: number): number; run(n: number): number };
  };
  const x = noise(4096, 9, 0.8);
  new Float32Array(exports.memory.buffer, exports.setup(SR, 2500, 12), 4096).set(x);
  const fused = new Float32Array(exports.memory.buffer, exports.run(4096), 4096).slice();

  const [driven] = await adaaSaturate.render({ sampleRate: SR, input: [x], params: { drive: 12 } });
  const [chained] = await trapezoidalSvf.render({ sampleRate: SR, input: [driven!], params: { cutoff: 2500 } });
  expect(same(fused, chained!)).toBe(true);
});
