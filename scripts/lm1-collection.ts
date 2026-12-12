/** The LM-1's collection for the docs site (docs/audio/lm1.dmw): ten multisounds cut from the defuss-music-workstation
 * package's Libre Studio pack (MIT, generated), about 2 MB where the whole pack is 40 MB, which the repository would
 * carry in docs/. Its sounds are numbered 0 to 9 in LIST's order, so the module's `sound` parameter counts them so.
 * Why a cut rather than the published packs: the docs site loads nothing from another site, and its e2e runs offline.
 * VERIFIED: e2e/docs.ts plays the LM-1's card and the patch editor on this file, and e2e/run.ts renders it in Node and
 * plays it live in Chromium. */
import { readPack } from 'defuss-music-workstation';

const LIST = ['Tine keys', 'Tonewheel', 'Nylon string', 'Electric bass', 'Bowed ensemble', 'Horn section', 'Concert flute', 'Vibraphone', 'Atmosphere', 'Round synth bass'];

/** A DMW1 pack (the bytes readPack reads) holding LIST's multisounds of `libre` and only their PCM. */
export function lm1Collection(libre: ArrayBuffer): Uint8Array {
  const { meta, pcm } = readPack(libre);
  const keyOf = new Map(Object.entries(meta.soundNames).map(([key, name]) => [name, key]));
  const samples: typeof meta.samples = [], remap = new Map<number, number>(), parts: Int16Array[] = [];
  let at = 0;
  const sounds: typeof meta.sounds = {}, soundNames: Record<string, string> = {};
  LIST.forEach((name, k) => {
    const key = keyOf.get(name);
    if (key === undefined || !meta.sounds[key]) throw new Error(`lm1 collection: Libre Studio has no multisound "${name}"`);
    sounds[k] = meta.sounds[key]!.map((zone) => {
      if (!remap.has(zone.sample)) {
        const s = meta.samples[zone.sample]!, n = s.frames * s.channels;
        parts.push(pcm.subarray(s.offset, s.offset + n));
        remap.set(zone.sample, samples.push({ ...s, offset: at }) - 1);
        at += n;
      }
      return { ...zone, sample: remap.get(zone.sample)! };
    });
    soundNames[k] = name;
  });
  const json = new TextEncoder().encode(JSON.stringify({
    version: 1, label: 'Libre Studio, ten multisounds', provenance: `${meta.provenance}; cut to ten multisounds for the defuss-audio-processors docs`,
    samples, sounds, soundNames, banks: [], foreign: [],
  }));
  const start = 8 + Math.ceil(json.length / 4) * 4, out = new Uint8Array(start + at * 2), view = new DataView(out.buffer);
  view.setUint32(0, 0x444d5731);
  view.setUint32(4, json.length, true);
  out.set(json, 8);
  const body = new Int16Array(out.buffer, start);
  let to = 0;
  for (const p of parts) { body.set(p, to); to += p.length; }
  return out;
}
