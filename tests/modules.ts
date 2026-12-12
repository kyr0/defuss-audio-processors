/** Every processor under src/<group>/, found by file, so a new module joins the shared contract tests in
 * runtime.test.ts without a list to edit. A processor is any export with a spec and a render function. */
import { Glob } from 'bun';
import { join } from 'node:path';
import type { Processor } from '../src/processor.ts';

const src = join(import.meta.dir, '../src');
const found = new Set<Processor>();
for (const file of [...new Glob('*/*.ts').scanSync(src)].sort())
  for (const value of Object.values(await import(join(src, file))))
    if (value && typeof value === 'object' && 'spec' in value && 'render' in value) found.add(value as Processor);

const byName = (a: Processor, b: Processor) => a.spec.name.localeCompare(b.spec.name);
/** The Wasm modules of this package; an instrument of another package (src/instrument.ts) has no `wasm`. */
export const processors: Processor[] = [...found].filter((p) => p.spec.wasm).sort(byName);
export const instruments: Processor[] = [...found].filter((p) => !p.spec.wasm).sort(byName);

/** Paths of every built Wasm module, processors and others (the FFT) alike. */
const root = join(import.meta.dir, '..');
export const wasmFiles: string[] = [...new Glob('wasm/*/*.wasm').scanSync(root)].sort().map((f) => join(root, f));
