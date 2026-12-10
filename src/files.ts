/** WAV files on disk for Node and Bun. Node's fs is looked up when a function runs (process.getBuiltinModule), not
 * imported, as load() in offline.ts reads Wasm from file: URLs: the package root stays importable in browsers, and
 * bundlers never try to resolve node:fs. A separate `./node` entry would do the same with one more import path for
 * users to learn and every export-walking consumer (e2e/consumer/modules.mjs, the docs' import map) to skip.
 * VERIFIED: tests/files.test.ts, and make e2e runs examples/drum-enhance.mjs from the packed package in Node and Bun. */

import type { Recording } from './engine.ts';
import { decodeWav, encodeWav } from './recorders/wav.ts';

type Fs = typeof import('node:fs/promises');

function fs(caller: string): Fs {
  const fs = globalThis.process?.getBuiltinModule?.('node:fs/promises') as Fs | undefined;
  if (!fs) throw new Error(`${caller}: files on disk need Node >= 22.3 or Bun`);
  return fs;
}

/** Reads a WAV file and decodes it (the formats `decodeWav` reads). */
export async function readWav(path: string | URL): Promise<Recording> {
  return decodeWav(await fs('readWav').readFile(path));
}

/** Writes channels of equal length as a 32-bit float WAV (`encodeWav`), replacing any file at `path`. The folder must
 * exist. */
export async function writeWav(path: string | URL, sampleRate: number, channels: readonly Float32Array[]): Promise<void> {
  await fs('writeWav').writeFile(path, encodeWav(sampleRate, channels));
}
