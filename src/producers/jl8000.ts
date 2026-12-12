// VERIFIED: tests/producers/instruments.test.ts renders this module through the defuss-va-synth package's engine.
import { jl8000 as facade } from 'defuss-va-synth';
import { instrument } from '../instrument.ts';

/** The defuss JL8000 from the defuss-va-synth package ((GPL-3.0-only AND AGPL-3.0-only); an optional peer, installed
 * beside this package): an emulated JP-8000 board, its CPU and DSP, booting the package's free firmware image (or
 * `firmware`). MIDI plays it (notes, program changes, controllers, SysEx). Its 59 parameters are the patch bytes from
 * the LFO 1 waveform to the oscillator shift and the key mode, whole numbers the instrument receives as DT1 SysEx; their
 * defaults are the free image's power-on values. It boots for 2 s before its first frame. Not a Wasm module of this
 * package (src/instrument.ts): no rack holds it. */
export const jl8000 = instrument('jl8000', facade);
export const { spec, load, render, live } = jl8000;
