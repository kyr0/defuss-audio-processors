// Prints each processor's Wasm size and the memory one stereo instance holds after init (48 kHz, default capacity).
// VERIFIED: the README memory figures come from this script.
import { readFileSync } from 'node:fs';
import { processors } from '../tests/modules.ts';

for (const p of processors) {
  const bytes = readFileSync(p.spec.wasm!);
  const exports = new WebAssembly.Instance(await p.load(), {}).exports as {
    memory: WebAssembly.Memory;
    dap_init(sr: number, channels: number, capacity: number): number;
  };
  exports.dap_init(48000, 2, p.spec.capacity?.default ?? 0);
  console.log(`${p.spec.name.padEnd(24)} wasm=${bytes.length}B memory=${exports.memory.buffer.byteLength / 1024}KiB`);
}
