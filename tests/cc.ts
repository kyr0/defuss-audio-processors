/** Compiles a test-only C file to Wasm with the wasi-sdk clang that mise.toml pins (WASI_SDK overrides), into tmp/.
 * Returns the .wasm path and the compiler's stderr, which a passing build leaves empty. */
import { mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';

const root = join(import.meta.dir, '..');

export function compileWasm(source: string, flags: string[] = []): { wasm: string; stderr: string } {
  const sdk = process.env.WASI_SDK || Bun.spawnSync(['mise', 'where', 'github:WebAssembly/wasi-sdk'], { cwd: root }).stdout.toString().trim();
  mkdirSync(join(root, 'tmp'), { recursive: true });
  const wasm = join(root, 'tmp', basename(source).replace(/\.c$/, '.wasm'));
  const cc = Bun.spawnSync([join(sdk, 'bin/clang'), '--target=wasm32-wasip1', '-std=c11', '-O3', '--no-wasm-opt', '-Wall', '-Wextra', '-Werror',
    '-nostartfiles', '-Wl,--no-entry', ...flags, '-o', wasm, join(root, source), '-lm'], { stderr: 'pipe' });
  return { wasm, stderr: cc.stderr.toString() };
}
