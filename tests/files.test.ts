import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readWav, writeWav } from '../src/files.ts';
import { encodeWav } from '../src/recorders/wav.ts';

// requested 2026-12-10: an API for Node and Bun that runs a WAV file from disk through a pipeline; each test works in
// a throwaway folder of the system's temp directory
function inTemp(body: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'dap-files-'));
  return body(dir).finally(() => rmSync(dir, { recursive: true, force: true }));
}

test('writeWav writes encodeWav\'s bytes; readWav reads them back, by path and by file: URL', () =>
  inTemp(async (dir) => {
    const path = join(dir, 'take.wav'), l = Float32Array.of(0.5, -1.25, 0), r = Float32Array.of(1, 0.25, -0.5);
    await writeWav(path, 22050, [l, r]);
    expect([...readFileSync(path)]).toEqual([...encodeWav(22050, [l, r])]);
    for (const at of [path, new URL(`file://${path}`)]) expect(await readWav(at)).toEqual({ sampleRate: 22050, channels: [l, r] });
  }));

test('readWav of a missing file and writeWav into a missing folder reject with the file system\'s error', () =>
  inTemp(async (dir) => {
    await expect(readWav(join(dir, 'missing.wav'))).rejects.toThrow('ENOENT');
    await expect(writeWav(join(dir, 'no/such/folder.wav'), 48000, [new Float32Array(1)])).rejects.toThrow('ENOENT');
  }));
