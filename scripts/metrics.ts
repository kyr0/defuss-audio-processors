// Prints each processor's Wasm size and the memory one stereo instance holds after init (48 kHz, default capacity).
// VERIFIED: the README memory figures come from this script.
import { readFileSync } from 'node:fs';
import { delay } from '../src/delay.ts';
import { onepole } from '../src/onepole.ts';
import { plate } from '../src/plate.ts';
import { saturate } from '../src/saturate.ts';
import { svf } from '../src/svf.ts';
import { yin } from '../src/yin.ts';

for (const p of [onepole, svf, saturate, delay, plate, yin]) {
  const bytes = readFileSync(p.spec.wasm);
  const exports = new WebAssembly.Instance(await p.load(), {}).exports as {
    memory: WebAssembly.Memory;
    dap_init(sr: number, channels: number, capacity: number): number;
  };
  exports.dap_init(48000, 2, p.spec.capacity?.default ?? 0);
  console.log(`${p.spec.name.padEnd(9)} wasm=${bytes.length}B memory=${exports.memory.buffer.byteLength / 1024}KiB`);
}
