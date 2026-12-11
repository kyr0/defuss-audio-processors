/** Three bands of a rack's audio (plans/01-existing-processors-20261210-bfd26955.md A4, "Width and multiband
 * modulation"): `splitBands` gives the nodes and audio cables that split a source into low, mid and high with
 * Linkwitz-Riley crossovers (filters/linkwitz_riley_filter, fourth order), at `low` and then the upper branch at `high`,
 * and run the low band through a crossover at `high` too, its two outputs summed. The low band then carries the same
 * allpass phase at `high` as the mid and high bands, so the three bands, each left alone, add up to the source through
 * the two crossovers' allpasses in cascade: no notch or bump at either crossover. Each band goes into a node of the
 * caller's (a gain, a width node, a processor), whose outputs the caller sums.
 * Why the allpass on the low band rather than splitting the low branch again: the low band needs only the phase of the
 * split at `high`, and the crossover's two outputs summed are that allpass, with the crossover's own coefficients.
 * VERIFIED: tests/bands.test.ts nulls the neutral split against the cascade of the two crossovers' sums within 2e-6. */
import type { AudioCable, RackNode } from './rack.ts';

/** The crossover's export path, which `RackOptions.processors` must hold. */
export const CROSSOVER = 'filters/linkwitz_riley_filter';

export interface BandSplit {
  nodes: RackNode[];
  audio: AudioCable[];
}

/** Nodes (named `${id}.split1`, `${id}.lowAllpass`, `${id}.split2`) and cables splitting `from` at `low` and `high` Hz
 * (20 to 20000, low below high) into the nodes `into` (low, mid, high). */
export function splitBands(id: string, from: string, [low, high]: readonly [number, number], into: readonly [string, string, string]): BandSplit {
  if (!(low >= 20 && high > low && high <= 20000)) throw new RangeError(`splitBands: crossovers ${low} and ${high} Hz need 20 <= low < high <= 20000`);
  const split1 = `${id}.split1`, allpass = `${id}.lowAllpass`, split2 = `${id}.split2`;
  const crossover = (node: string, cutoff: number): RackNode => ({ id: node, kind: 'processor', processor: CROSSOVER, params: { cutoff } });
  return {
    nodes: [crossover(split1, low), crossover(allpass, high), crossover(split2, high)],
    audio: [
      { from, to: split1 },
      { from: split1, to: allpass }, { from: split1, channel: 2, to: split2 },
      { from: allpass, to: into[0] }, { from: allpass, channel: 2, to: into[0] },
      { from: split2, to: into[1] }, { from: split2, channel: 2, to: into[2] },
    ],
  };
}
