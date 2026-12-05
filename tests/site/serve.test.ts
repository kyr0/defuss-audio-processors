// The docs server's contract (`make start`, requested 2026-12-05): it serves the files of one folder and nothing outside
// it, with index.html for a folder.
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { serveDocs } from '../../scripts/serve-docs.ts';

const base = join(import.meta.dir, '../../tmp/serve-test'), dir = join(base, 'site');
let server: ReturnType<typeof serveDocs>;
let url: string;

beforeAll(() => {
  rmSync(base, { recursive: true, force: true });
  mkdirSync(join(dir, 'lib'), { recursive: true });
  writeFileSync(join(dir, 'index.html'), '<!doctype html><p>home</p>');
  writeFileSync(join(dir, 'lib/m.wasm'), new Uint8Array([0, 97, 115, 109]));
  writeFileSync(join(base, 'secret.txt'), 'outside');
  server = serveDocs(dir, 0);
  url = `http://127.0.0.1:${server.port}`;
});
afterAll(() => {
  server.stop(true);
  rmSync(base, { recursive: true, force: true });
});

test('serves index.html for the folder and files with their type, no isolation headers', async () => {
  const home = await fetch(`${url}/`);
  expect(home.status).toBe(200);
  expect(await home.text()).toContain('home');
  expect(home.headers.get('cross-origin-embedder-policy')).toBeNull();
  const wasm = await fetch(`${url}/lib/m.wasm`);
  expect(wasm.headers.get('content-type')).toBe('application/wasm');
  expect(new Uint8Array(await wasm.arrayBuffer())).toEqual(new Uint8Array([0, 97, 115, 109]));
});

test('404 for a missing file and for a path out of the folder', async () => {
  expect((await fetch(`${url}/nothing.js`)).status).toBe(404);
  expect((await fetch(`${url}/%2e%2e/secret.txt`)).status).toBe(404);
  expect((await fetch(`${url}/..%2fsecret.txt`)).status).toBe(404);
});
