import { expect, test } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { saturate } from '../src/saturate.ts';
import { svf } from '../src/svf.ts';
import { noise, same, SR } from './dsp.ts';

const root = join(import.meta.dir, '..');

test('glue code that fuses two cores per sample equals the two processors in a row', async () => {
  const sdk = process.env.WASI_SDK || Bun.spawnSync(['mise', 'where', 'github:WebAssembly/wasi-sdk'], { cwd: root }).stdout.toString().trim();
  mkdirSync(join(root, 'tmp'), { recursive: true });
  const wasm = join(root, 'tmp/glue-strip.wasm');
  const cc = Bun.spawnSync([join(sdk, 'bin/clang'), '--target=wasm32-wasip1', '-std=c11', '-O3', '-Wall', '-Wextra', '-Werror',
    '-nostartfiles', '-Wl,--no-entry', '-o', wasm, join(root, 'tests/glue/strip.c'), '-lm'], { stderr: 'pipe' });
  expect(cc.stderr.toString()).toBe('');
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(await Bun.file(wasm).arrayBuffer()), {}) as unknown as {
    exports: { memory: WebAssembly.Memory; setup(sr: number, cutoff: number, drive: number): number; run(n: number): number };
  };
  const x = noise(4096, 9, 0.8);
  new Float32Array(exports.memory.buffer, exports.setup(SR, 2500, 12), 4096).set(x);
  const fused = new Float32Array(exports.memory.buffer, exports.run(4096), 4096).slice();

  const [driven] = await saturate.render({ sampleRate: SR, input: [x], params: { drive: 12 } });
  const [chained] = await svf.render({ sampleRate: SR, input: [driven!], params: { cutoff: 2500 } });
  expect(same(fused, chained!)).toBe(true);
});
