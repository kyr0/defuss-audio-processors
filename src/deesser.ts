/** De-essing and dynamic EQ as racks (plans/01-existing-processors-20261210-bfd26955.md A5, "Dynamic EQ / sidechain EQ /
 * de-esser"): `dynamicEqRack` chains up to four dynamic_eq bands, each with its own settings (split or wideband mode,
 * listen), and can put out what the bands removed instead of the result (`delta`: the input minus the output, both
 * on one timeline); `SIBILANCE` holds starting points for voices; `learnThreshold` sets a band's threshold from
 * voiced material through the band's own detector.
 * Why a chain of the shipped band rather than a four-band core: each band keeps its tested detector, listen and
 * modes, and the rack's delay compensation keeps the delta aligned should a band ever gain latency.
 * VERIFIED: tests/deesser.test.ts. */
import type { Processor } from './processor.ts';
import type { RackDoc, RackNode } from './rack.ts';

/** The dynamic EQ's export path, which RackOptions.processors must hold. */
export const DYNAMIC_EQ = 'effects/dynamic_eq';

/** Starting points for de-essing (dynamic_eq parameters): a high shelf or a bell over the sibilance, its detector a
 * narrow band where the esses are loudest. Threshold -30 dB is a starting value; learnThreshold sets it from the voice. */
export const SIBILANCE: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  /** Lower voices: the band from 4.5 kHz. */
  low: { type: 2, frequency: 4500, q: 0.7, threshold: -30, ratio: 6, range: -10, attack: 0.001, release: 0.06, detectorFrequency: 5500, detectorQ: 2, mode: 0 },
  /** Higher voices: from 6.5 kHz. */
  high: { type: 2, frequency: 6500, q: 0.7, threshold: -30, ratio: 6, range: -10, attack: 0.001, release: 0.06, detectorFrequency: 7500, detectorQ: 2, mode: 0 },
  /** The whole voice down while an ess sounds (wideband), for esses that a band cut would leave lisping. */
  wideband: { type: 0, frequency: 7000, q: 1, threshold: -30, ratio: 4, range: -8, attack: 0.001, release: 0.06, detectorFrequency: 7000, detectorQ: 2, mode: 1 },
};

/** Up to four dynamic_eq bands in series (`band1` .. `band4`); `delta` puts out the input minus the result. */
export function dynamicEqRack(bands: readonly Readonly<Record<string, number>>[], o: { delta?: boolean } = {}): RackDoc {
  if (bands.length < 1 || bands.length > 4) throw new RangeError('dynamicEqRack: 1 to 4 bands');
  const ids = bands.map((_, k) => `band${k + 1}`);
  const nodes: RackNode[] = bands.map((params, k) => ({ id: ids[k]!, kind: 'processor', processor: DYNAMIC_EQ, params }));
  const chain = ids.map((id, k) => ({ from: k ? ids[k - 1]! : 'input', to: id }));
  const last = ids[ids.length - 1]!;
  if (!o.delta) return { nodes, audio: [...chain, { from: last, to: 'output' }] };
  // the input and the inverted result meet at the output; the rack delays the input by the chain's latency
  return { nodes: [...nodes, { id: 'invert', kind: 'gain', gain: -1, glide: 0 }], audio: [...chain, { from: last, to: 'invert' }, { from: 'invert', to: 'output' }, { from: 'input', to: 'output' }] };
}

/** A threshold for `band` (dynamic_eq parameters) from voiced material: the band's own detector signal (its listen
 * output) in frames of 10 ms, each frame's peak in dB, and the level the frames exceed `share` of the time (default
 * 0.5, the median frame: the voice's usual level in the band) plus `margin` dB (default 6), clamped to the threshold's
 * range, so the band acts where an ess rises above the voice's usual level there.
 * Why the median and not the loudest frames: esses can fill a quarter of a sung or spoken passage, so the loudest
 * tenth of frames are the esses themselves, and a threshold just under them cuts them by less than a decibel (tests/
 * deesser.test.ts measured 0.7 dB at 7 kHz). */
export async function learnThreshold(dynamicEq: Processor, band: Readonly<Record<string, number>>, input: readonly Float32Array[], sampleRate: number, o: { share?: number; margin?: number } = {}): Promise<number> {
  const share = o.share ?? 0.5, margin = o.margin ?? 6;
  if (!(share > 0 && share < 1)) throw new RangeError('learnThreshold: a share between 0 and 1');
  const [l, r] = await dynamicEq.render({ sampleRate, input: [...input], params: { ...band, listen: 1 } });
  const frame = Math.max(1, Math.round(0.01 * sampleRate)), levels: number[] = [];
  for (let at = 0; at + frame <= l!.length; at += frame) {
    let peak = 0;
    for (let i = at; i < at + frame; i++) peak = Math.max(peak, Math.abs(l![i]!), Math.abs((r ?? l)![i]!));
    levels.push(20 * Math.log10(Math.max(peak, 1e-6)));
  }
  if (!levels.length) throw new RangeError('learnThreshold: at least 10 ms of input');
  levels.sort((a, b) => a - b);
  const usual = levels[Math.min(levels.length - 1, Math.floor((1 - share) * levels.length))]!;
  return Math.min(0, Math.max(-60, usual + margin));
}
