// The click scores of tests/clicks.test.ts for the modules whose name matches a pattern, every case of every
// continuous parameter, worst first per parameter:
//   bun scripts/click-scores.ts <pattern> [--wasm=<file.wasm>]
// `--wasm` renders the one matching module through another build (an A/B against tmp/base/, say). Below 3 is smooth;
// `jump` is a jump against the same change turned over 100 ms, `turn` that slow turn against the settings held still
// (tests/click.ts, jumpScores).
// VERIFIED: on 2026-12-06 it printed the scores tests/clicks.test.ts bounds, e.g. volume_shaper depth jump 3.37 and
// position turn 3.52, since both call the same jumpScores with the same six cases.
import { pathToFileURL } from 'node:url';
import { defineProcessor } from '../src/processor.ts';
import { jumpScores } from '../tests/click.ts';
import { processors } from '../tests/modules.ts';

const pattern = new RegExp(process.argv[2] ?? '.');
const wasm = process.argv.find((a) => a.startsWith('--wasm='))?.slice(7);
const group = (p: (typeof processors)[number]) => p.spec.wasm!.pathname.split('/').at(-2)!;

for (const found of processors.filter((p) => pattern.test(p.spec.name))) {
  const p = wasm ? defineProcessor({ ...found.spec, wasm: pathToFileURL(wasm) }) : found;
  const events = p.spec.name === 'envelope' ? [{ frame: 0, param: 'gate', value: 1 }] : [];
  for (const q of p.spec.params) {
    if (q.values) continue;
    const at = (f: number) => q.min + f * (q.max - q.min);
    const cases = [['default>0%', q.default, at(0)], ['default>25%', q.default, at(0.25)], ['default>75%', q.default, at(0.75)],
      ['default>100%', q.default, at(1)], ['0%>100%', at(0), at(1)], ['100%>0%', at(1), at(0)]] as const;
    let jump = [0, ''] as [number, string], turn = [0, ''] as [number, string];
    for (const [label, from, to] of cases) {
      if (from === to) continue;
      const s = await jumpScores(p, q.name, from, to, { asGain: group(p) === 'modulators', events });
      if (s.jump > jump[0]) jump = [s.jump, label];
      if (s.turn > turn[0]) turn = [s.turn, label];
    }
    const flag = jump[0] >= 3 || turn[0] >= 3 ? '  <-- 3 or more' : '';
    console.log(`${p.spec.name}.${q.name}  jump ${jump[0].toFixed(2)} (${jump[1]})  turn ${turn[0].toFixed(2)} (${turn[1]})${flag}`);
  }
}
