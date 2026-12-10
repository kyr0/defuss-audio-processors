/** Rack files (src/rack-file.ts; plans/01-existing-processors-20261210-bfd26955.md A3, human decisions 2026-12-10:
 * .drack, with the module presets its nodes refer to inside the file). */
import { describe, expect, test } from 'bun:test';
import { DSON } from 'defuss-dson';
import { adaaSaturate } from '../src/effects/adaa_saturate.ts';
import { limiter } from '../src/effects/limiter.ts';
import { compileRack, renderRack, type RackDoc } from '../src/rack.ts';
import { rackOf, readRackFile, writeRackFile, type RackPreset } from '../src/rack-file.ts';
import { writePatch } from '../src/ui/patch/format.ts';
import { INPUT, INPUT_PORTS, OUTPUT, OUTPUT_PORTS, patchNode } from '../src/ui/patch/model.ts';

const processors = { 'effects/adaa_saturate': adaaSaturate, 'effects/limiter': limiter };
const presets = {
  hot: { name: 'Hot', processor: 'effects/adaa_saturate', params: { drive: 18, mix: 0.5 } },
  safe: { name: 'Safe ceiling', processor: 'effects/limiter', params: { ceiling: -3 } },
} satisfies Record<string, RackPreset>;
/** Two saturators on one preset, the second with its own mix over it, into a limiter on another. */
const rack: RackDoc = {
  nodes: [
    { id: 'a', kind: 'processor', processor: 'effects/adaa_saturate', preset: 'hot' },
    { id: 'b', kind: 'processor', processor: 'effects/adaa_saturate', preset: 'hot', params: { mix: 1 } },
    { id: 'l', kind: 'processor', processor: 'effects/limiter', preset: 'safe' },
  ],
  audio: [{ from: 'input', to: 'a' }, { from: 'a', to: 'b' }, { from: 'b', to: 'l' }, { from: 'l', to: 'output' }],
};
const SAVED = new Date('2026-12-10T12:00:00Z');

describe('rack files (.drack)', () => {
  test('a written file reads back as it was: name, date, presets and rack', async () => {
    const file = await readRackFile(await writeRackFile('Bus', rack, { presets, saved: SAVED }), processors);
    expect(file).toEqual({ format: 'defuss-rack', version: 1, name: 'Bus', saved: SAVED, presets, rack });
  });

  test('a node takes its preset\'s parameters, its own over them, and renders as the rack with them inline', async () => {
    const file = await readRackFile(await writeRackFile('Bus', rack, { presets, saved: SAVED }), processors);
    const resolved = rackOf(file);
    expect(resolved.nodes).toEqual([
      { id: 'a', kind: 'processor', processor: 'effects/adaa_saturate', params: { drive: 18, mix: 0.5 } },
      { id: 'b', kind: 'processor', processor: 'effects/adaa_saturate', params: { drive: 18, mix: 1 } },
      { id: 'l', kind: 'processor', processor: 'effects/limiter', params: { ceiling: -3 } },
    ]);
    const x = Float32Array.from({ length: 9600 }, (_, i) => 0.8 * Math.sin((2 * Math.PI * 220 * i) / 48000));
    const o = { sampleRate: 48000, processors, input: [x, x] };
    const [a, b] = await Promise.all([renderRack(resolved, o), renderRack({ ...rack, nodes: resolved.nodes }, o)]);
    expect(a).toEqual(b);
    expect(Math.max(...a[0]!.map(Math.abs))).toBeLessThan(10 ** (-3 / 20) * 1.01); // the limiter's preset ceiling holds
  });

  test('refused with the reason: not DSON, a patch editor file, a newer version, a missing or mismatched preset, a rack compileRack refuses', async () => {
    const file = (f: Record<string, unknown>) => DSON.stringify({ format: 'defuss-rack', version: 1, name: 'Bus', saved: SAVED, presets, rack, ...f });
    await expect(readRackFile('{ not')).rejects.toThrow('not DSON');
    const patch = writePatch('Rig', { schemaVersion: 1, id: 'p', title: 'Rig', groups: [], nodes: [patchNode('input', INPUT, 'Input', 0, 0, INPUT_PORTS), patchNode('output', OUTPUT, 'Output', 200, 0, OUTPUT_PORTS)], edges: [] });
    await expect(readRackFile(patch)).rejects.toThrow('patch editor file');
    await expect(readRackFile(file({ version: 2 }))).rejects.toThrow('version 2 is newer');
    await expect(readRackFile(file({ presets: { safe: presets.safe } }))).rejects.toThrow('node a: no preset hot');
    await expect(readRackFile(file({ presets: { hot: presets.safe, safe: presets.safe } }))).rejects.toThrow('node a: preset hot is for effects/limiter');
    await expect(readRackFile(file({ presets: { ...presets, hot: { ...presets.hot, params: { drive: 'loud' } } } }))).rejects.toThrow('preset hot: drive is not a finite number');
    const unknown = file({ rack: { ...rack, audio: [...rack.audio, { from: 'a', to: 'nowhere' }] } });
    await expect(readRackFile(unknown)).resolves.toBeDefined(); // the shape is fine without processors
    await expect(readRackFile(unknown, processors)).rejects.toThrow('no node nowhere');
    await expect(writeRackFile('Bus', rack, { presets: { hot: presets.hot } })).rejects.toThrow('node l: no preset safe');
  });

  test('compileRack takes only resolved nodes', async () => {
    await expect(compileRack(rack, { sampleRate: 48000, processors })).rejects.toThrow('node a: preset hot is not resolved');
  });
});
