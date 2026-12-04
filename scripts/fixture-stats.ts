// Adds a SHA-256 and the statistics of tests/vital.ts stats() (RMS, peak, DC, 64-bin histogram, octave bands) to every
// fixture JSON under the given directory, for the recorded inputs and outputs, so a fixture documents what it holds.
// Run by make oracle after the recorder. VERIFIED: tests/vital.ts expectFixture() reads the stats it writes.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Glob } from 'bun';
import { readF32, stats } from '../tests/vital.ts';

const root = process.argv[2] ?? 'tests/fixtures';
const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
let n = 0;
for (const file of [...new Glob('**/*.json').scanSync(root)].sort()) {
  const path = join(root, file);
  const json = JSON.parse(readFileSync(path, 'utf8'));
  const dir = dirname(path);
  if (file.startsWith('inputs/')) {
    const f32 = join(dir, `${json.name}.f32`);
    json.sha256 = sha(f32);
    json.stats = await Promise.all(readF32(f32, json.channels).map((c) => stats(c, json.sampleRate)));
  } else {
    if (json.input) json.input.sha256 = sha(join(dir, json.input.file));
    const f32 = join(dir, json.output.file);
    json.output.sha256 = sha(f32);
    json.output.stats = await Promise.all(readF32(f32, json.output.channels).map((c) => stats(c, json.sampleRate)));
  }
  writeFileSync(path, `${JSON.stringify(json, null, 2)}\n`);
  n++;
}
console.log(`${new Date().toISOString()} INFO fixture stats written files=${n} root=${root}`);
