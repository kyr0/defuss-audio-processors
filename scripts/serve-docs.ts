// Serves the docs site (docs/) as GitHub Pages does: files only, no COOP or COEP header, so a local preview isolates
// the page through docs/coi.js the same way the published site does. `make start` runs it detached, `make stop` ends
// it with SIGTERM; e2e/docs.ts serves through the same function.
//
//     bun scripts/serve-docs.ts     (DOCS_PORT, default 8484; binds 127.0.0.1)
//
// VERIFIED: tests/site/serve.test.ts checks files, index.html for a folder, 404 for a missing file and for a path
// that climbs out of the folder.
import { extname, join, resolve, sep } from 'node:path';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm',
  '.wav': 'audio/wav', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.json': 'application/json',
};

/** A static file server for `dir` on 127.0.0.1:`port` (0: any free port); `log` gets one line per request. */
export function serveDocs(dir: string, port: number, log: (line: string) => void = () => {}): ReturnType<typeof Bun.serve> {
  const root = resolve(dir);
  return Bun.serve({
    hostname: '127.0.0.1',
    port,
    async fetch(request) {
      const t0 = performance.now(), url = new URL(request.url);
      let path: string;
      try {
        path = decodeURIComponent(url.pathname);
      } catch {
        path = '/';
      }
      const file = join(root, path.endsWith('/') ? `${path}index.html` : path);
      const found = (file === root || file.startsWith(root + sep)) && (await Bun.file(file).exists());
      const response = found
        ? new Response(Bun.file(file), { headers: { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' } })
        : new Response('not found', { status: 404 });
      log(`${new Date().toISOString()} INFO request method=${request.method} path=${url.pathname} status=${response.status} ms=${(performance.now() - t0).toFixed(1)}`);
      return response;
    },
  });
}

if (import.meta.main) {
  const raw = process.env.DOCS_PORT || '8484', port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error(`${new Date().toISOString()} ERROR invalid DOCS_PORT value=${raw} expected=1..65535`);
    process.exit(2);
  }
  let server: ReturnType<typeof serveDocs>;
  try {
    server = serveDocs(join(import.meta.dir, '../docs'), port, (line) => console.log(line));
  } catch (e) {
    console.error(`${new Date().toISOString()} ERROR cannot listen port=${port} code=${(e as { code?: string }).code ?? 'unknown'} hint=set DOCS_PORT in .env`);
    process.exit(1);
  }
  console.log(`${new Date().toISOString()} INFO serving dir=docs url=http://127.0.0.1:${server.port}/`);
  const stop = (signal: string) => {
    server.stop(true);
    console.log(`${new Date().toISOString()} INFO stopped signal=${signal}`);
    process.exit(0);
  };
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGINT', () => stop('SIGINT'));
}
