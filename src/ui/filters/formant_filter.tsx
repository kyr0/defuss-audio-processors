/** @jsxImportSource defuss */
/** The formant filter's view (plans/2026-12-08_21-49_hero-rig-workflow.md P1): its vowel on the XY pad, each corner
 * labelled with the vowel c/filters/formant_filter.h places there for the style, over its controls.
 * VERIFIED: e2e/docs.ts moves the vowel's x by 0.02 with an arrow on the card. */
import { formantFilter } from '../../filters/formant_filter.ts';
import { bindXYPad, XYPad, type SetParam } from '../pads.tsx';

export const processor = formantFilter;

/** Corner vowels by style: (0, 0), (1, 0), (0, 1), (1, 1). */
const VOWELS = [['A', 'I', 'U', 'O'], ['A', 'O', 'I', 'E']] as const;

export const Figures = () => <XYPad label="Vowel position" caption="Drag between the vowels at the corners, or focus the dot and use the arrows" />;

export const bind = (root: HTMLElement, set: SetParam) => bindXYPad(root, set, { corners: (p) => VOWELS[Math.trunc(p.style ?? 0)] ?? VOWELS[0] });
