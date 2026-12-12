// VERIFIED: tests/producers/instruments.test.ts checks that this module asks for a firmware image.
import { vaccineB as facade } from 'defuss-va-synth';
import { instrument } from '../instrument.ts';

/** The defuss Vaccine B from the defuss-va-synth package ((GPL-3.0-only AND AGPL-3.0-only); an optional peer,
 * installed beside this package): an emulated Virus B board, its CPU and DSP. It boots no firmware of its own: pass
 * the user's image as `firmware`, or set `vaccine_b.firmware` once, as its view does with a file the user picks. MIDI
 * plays it. Its 197 parameters are the single program's parameters of pages A and B, whole numbers sent as parameter
 * changes to the edit buffer; their defaults are neutral reset values, while the instrument starts with the image's
 * program. Not a Wasm module of this package (src/instrument.ts): no rack holds it. */
export const vaccine_b = instrument('vaccine_b', facade);
export const { spec, load, render, live } = vaccine_b;
