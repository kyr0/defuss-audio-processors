/** Where a card's module changes the spectrum, for the live spectrum's cyan columns (requested 2026-12-07): one
 * column per frequency range a band acts on; overlapping columns add up. Only modules that act on bands have any: the
 * exciter (the band it drives, and where its harmonics land) and the equalizers (each band that changes something).
 * The crossover card (linkwitz_riley_filter) has columns of its own: each side of the cutoff whose level it changes
 * (crossoverBands), so a picked low band marks the highs it removes, as an EQ's low pass does.
 * Why ranges from the parameters rather than measured from the output: the column shows where a change is applied, even
 * while the input has nothing there to change.
 * VERIFIED: tests/site/bands.test.ts checks the ranges for each module; Playwright screenshots (2026-12-07) showed the
 * exciter's two overlapping columns from 1.5 and 3 kHz and the parametric EQ preset's cut, bell and shelf. */
import { PARAMETRIC_EQ_TYPES } from 'defuss-audio-processors/effects/parametric_eq';
import { eqQ, noteHz } from 'defuss-audio-processors/ui/units';

export type Band = readonly [lo: number, hi: number];

const LOW = 20, HIGH = 24000, AUDIBLE_DB = 0.05;

/** A bell's or notch's band between its half-gain points: N = 2 asinh(1 / (2 Q)) / ln 2 octaves (RBJ's cookbook
 * bandwidth), centred on f in octaves. */
export function bell(f: number, q: number): Band {
  const octaves = (2 * Math.asinh(1 / (2 * q))) / Math.LN2;
  return [f * 2 ** (-octaves / 2), f * 2 ** (octaves / 2)];
}

/** The range one filter shape acts on: a bell, notch or band pass around f, a low shelf or low cut below it, a high
 * shelf or high cut above it. Bells and shelves only with a gain that changes something. */
function shape(type: string, f: number, q: number, gain: number): Band | null {
  const audible = Math.abs(gain) >= AUDIBLE_DB;
  switch (type) {
    case 'bell': return audible ? bell(f, q) : null;
    case 'notch': case 'bandPass': return bell(f, q);
    case 'lowShelf': return audible ? [LOW, f] : null;
    case 'highShelf': return audible ? [f, HIGH] : null;
    case 'lowCut': return [LOW, f];
    case 'highCut': return [f, HIGH];
  }
  return null;
}

/** The frequency ranges the module of `path` acts on at parameters `p`; none for a module that does not act on bands. */
export function affectedBands(path: string, p: Readonly<Record<string, number>>): Band[] {
  const out: (Band | null)[] = [];
  switch (path) {
    case 'effects/exciter': {
      // the band above `frequency` up to `tone`, and its harmonics from the second (the third with odd ones only)
      if (!(p.amount! > 0)) break;
      const f = p.frequency!, top = Math.min(p.tone!, HIGH);
      out.push([f, top], [(p.even! > 0 ? 2 : 3) * f, top]);
      break;
    }
    case 'effects/parametric_eq':
      for (let k = 1; k <= 8; k++) {
        const type = PARAMETRIC_EQ_TYPES[p[`b${k}Type`]!] ?? 'off';
        out.push(shape(type, p[`b${k}Frequency`]!, p[`b${k}Q`]!, p[`b${k}Gain`]!));
      }
      break;
    case 'effects/equalizer':
      out.push(shape(p.lowMode ? 'lowCut' : 'lowShelf', noteHz(p.lowCutoff!), 1, p.lowGain!));
      out.push(shape(p.bandMode ? 'notch' : 'bell', noteHz(p.bandCutoff!), eqQ(p.bandResonance!), p.bandGain!));
      out.push(shape(p.highMode ? 'highCut' : 'highShelf', noteHz(p.highCutoff!), 1, p.highGain!));
      break;
    case 'effects/dynamic_eq': case 'effects/sidechain_eq': {
      // the band at its static gain or anywhere its range moves it
      const type = ['bell', 'lowShelf', 'highShelf'][p.type!] ?? 'bell';
      out.push(shape(type, p.frequency!, p.q!, Math.max(Math.abs(p.gain!), Math.abs(p.gain! + p.range!))));
      break;
    }
  }
  return out.filter((b): b is Band => b !== null && b[1] > b[0]);
}

/** The crossover card's columns: each side of `cutoff` played at a gain other than 1 (muted when its band is not
 * picked, or turned by its level knob), the low side from LOW, the high side up to HIGH.
 * VERIFIED: tests/site/bands.test.ts; a Playwright screenshot showed the column over the muted highs. */
export function crossoverBands(cutoff: number, lowGain: number, highGain: number): Band[] {
  const changed = (gain: number) => Math.abs(20 * Math.log10(Math.max(gain, 1e-6))) >= AUDIBLE_DB;
  return [changed(lowGain) ? [LOW, cutoff] as Band : null, changed(highGain) ? [cutoff, HIGH] as Band : null].filter((b): b is Band => b !== null);
}
